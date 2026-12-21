import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineTool, defineWorkflow, inputStep, outputStep, toolStep,
} from '@future-agi/omega-core';
import { verifyCloudGate } from '../cloud/check-gate.mjs';
import { artifactPath } from './artifact-paths.mjs';
import { evaluateCloud } from './cloud.mjs';
import { buildProvider } from './provider.mjs';
import {
  applyControl, createFixture, git, inspectChange, originalSha, publishableCandidate,
  relativePath, root, runBrowser, sha256, upstream,
} from './radio.mjs';
import { acquireRun, atomicJson, emit, readEvents, readJson, releaseKilledWorker } from './storage.mjs';

const script = fileURLToPath(import.meta.url);
const omegaVersion = '1.5.0';
const cases = new Set(['radio', 'smoke', 'false-positive', 'repeat']);

function localTool(name, execute) {
  return defineTool({
    name, description: name.replaceAll('_', ' '),
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute,
  });
}

function ensureCompleted(report, evidence = null) {
  const reason = report.verifier.status !== 'verified' ? report.verifier.reason
    : report.mode !== 'live' ? 'scripted-run' : evaluateCloud(evidence, report.verifier.candidateSha);
  return {
    ...report, decision: reason === 'cloud-gate-passed' ? 'ready-for-review' : 'held', reason,
    gate: evidence && {
      repository: evidence.repository, projectKey: evidence.projectKey, pullRequest: evidence.pullRequest,
      candidateSha: evidence.candidateSha, checkHeadSha: evidence.checkHeadSha,
      qualityGateStatus: evidence.qualityGateStatus, checkConclusion: evidence.checkConclusion,
      checkUrl: evidence.checkUrl,
    },
  };
}

function getStages(dir, input, record) {
  const workspace = join(dir, 'repair-workspace');
  const receipt = (name) => join(dir, name + '.json');
  const attempt = (name) => join(dir, name + '-' + randomUUID());

  function once(name, work) {
    return async () => {
      if (existsSync(receipt(name))) {
        record({ kind: 'stage.receipt-reused', stage: name });
        return readJson(receipt(name));
      }
      const started = performance.now();
      record({ kind: 'stage.started', stage: name });
      const result = await work();
      const completed = { ...result, elapsedMs: Math.round(performance.now() - started) };
      atomicJson(receipt(name), completed);
      record({ kind: 'stage.finished', stage: name,
        status: completed.status ?? completed.outcome, elapsedMs: completed.elapsedMs });
      return completed;
    };
  }

  return {
    probe: once('probe', async () => {
      const fixture = attempt('baseline');
      createFixture(fixture);
      if (input.case === 'false-positive') applyControl(fixture);
      const browser = attempt('before');
      const evidence = await runBrowser(fixture, browser);
      return {
        ...evidence, receipt: browser.slice(dir.length + 1),
        fixtureRevision: upstream, preimageSha256: sha256(readFileSync(join(fixture, relativePath))),
      };
    }),
    repair: once('repair', async () => {
      const probe = readJson(receipt('probe'));
      const held = (reason) => ({ status: 'held', reason });
      if (probe.outcome !== 'reproduced') {
        return held(probe.outcome === 'passed' ? 'regression-absent' : 'browser-evidence-invalid');
      }
      if (input.case === 'smoke') return held('smoke-probe-only');
      if (input.case === 'repeat') return held('previously-observed');
      if (existsSync(workspace)) return held('repair-interrupted');
      createFixture(workspace);

      if (input.mode === 'live') {
        const { runRepair } = await import('../repair/run-repair.mjs');
        const { status, reason, provider, preimageSha256, postimageSha256, receiptPath } = await runRepair({
          workspace, relativePath, observation: probe.keyboard[0].focus, outputDir: join(dir, 'tirion'),
        });
        return {
          status, reason: reason ?? null, provider: provider ?? null, preimageSha256: preimageSha256 ?? null,
          postimageSha256: postimageSha256 ?? null, receipt: receiptPath ? receiptPath.slice(dir.length + 1) : null,
        };
      }

      applyControl(workspace);
      return {
        status: 'patched', provider: 'scripted', preimageSha256: originalSha,
        postimageSha256: sha256(readFileSync(join(workspace, relativePath))),
      };
    }),
    verify: once('verifier', async () => {
      const repair = readJson(receipt('repair'));
      if (repair.status !== 'patched') return { status: 'held', reason: repair.reason ?? 'repair-held' };

      let updated;
      try {
        updated = inspectChange(workspace);
        assert.equal(repair.preimageSha256, originalSha);
        assert.equal(repair.postimageSha256, sha256(updated));
      } catch {
        return { status: 'held', reason: 'candidate-scope-or-hash-mismatch' };
      }

      const fixture = attempt('independent-fixture');
      createFixture(fixture);
      writeFileSync(join(fixture, relativePath), updated);
      const browser = attempt('after');
      const evidence = await runBrowser(fixture, browser);
      const after = { ...evidence, receipt: browser.slice(dir.length + 1) };
      if (after.outcome !== 'passed') return { status: 'held', reason: 'candidate-browser-failed', after };

      const candidate = attempt('candidate');
      const verified = publishableCandidate(candidate, input.baseSha, updated);
      writeFileSync(join(dir, 'candidate.diff'), verified.diff, { mode: 0o600 });
      return {
        status: 'verified', ...verified, candidate: candidate.slice(dir.length + 1), after,
      };
    }),
    gate: once('local-review', () => ensureCompleted({
      omegaVersion, case: input.case, mode: input.mode, baseSha: input.baseSha,
      fixtureRevision: upstream, startedAt: input.startedAt, finishedAt: new Date().toISOString(),
      probe: readJson(receipt('probe')), repair: readJson(receipt('repair')), verifier: readJson(receipt('verifier')),
    })),
  };
}

async function worker(dir, { resume = false, pauseVerifier = false } = {}) {
  const release = acquireRun(dir);
  try {
    const input = readJson(join(dir, 'input.json'));
    process.env.OMEGA_TOOL_JOURNAL_DIR = join(dir, 'omega-journal');
    const record = (event) => emit(dir, event);
    const stages = getStages(dir, input, record);
    const probeTool = localTool('run_probe', stages.probe);
    const verifierTool = localTool('run_verifier', stages.verify);
    const repairTool = localTool('run_repair', stages.repair);
    const gateTool = localTool('review_candidate', stages.gate);
    const provider = buildProvider({ mode: input.mode, emit: record });
    const probe = {
      id: 'probe', name: 'Keyboard probe', model: provider.id, tools: [probeTool.name],
      instructions: 'Use the pinned browser journey. Record the focus evidence.',
    };
    const verifier = {
      id: 'verifier', name: 'Independent verifier', model: provider.id, tools: [verifierTool.name],
      instructions: 'Run the unchanged browser assertions against the verified candidate. Report the outcome.',
    };
    const workflow = defineWorkflow({
      id: 'tab-shift-crew', name: 'Tab Shift',
      steps: [
        inputStep(),
        agentStep('probe', probe, { input: 'Probe the pinned radio-group fixture.' }),
        toolStep('repair', repairTool),
        agentStep('verifier', verifier, { input: 'Independently verify the scoped candidate.' }),
        toolStep('review', gateTool),
        outputStep('report', { inputFrom: 'nodes.review.content' }),
      ],
    }).workflow;

    const runner = new AgentWorkflowRunner({
      runtime: new OmegaRuntime({
        providers: new ProviderRegistry().register(provider),
        tools: new ToolRegistry().register(probeTool).register(verifierTool).register(repairTool).register(gateTool),
        maxModelCalls: 2,
      }),
      agents: [probe, verifier],
      durability: 'sync',
      async onCheckpoint(checkpoint, { workflowRunId }) {
        if (checkpoint.phase === 'failed') return;
        atomicJson(join(dir, 'checkpoint.json'), checkpoint);
        record({
          kind: 'checkpoint.saved', phase: checkpoint.phase, runId: workflowRunId,
          completed: checkpoint.completedNodeIds, next: checkpoint.nextNodeIds,
        });
        if (pauseVerifier && checkpoint.nextNodeIds.length === 1 && checkpoint.nextNodeIds[0] === 'verifier') {
          process.send({ kind: 'verifier-ready' });
          await new Promise(() => setInterval(() => {}, 1000));
        }
      },
    });

    record({ kind: resume ? 'worker.resumed' : 'worker.started', omegaVersion, mode: input.mode });
    const checkpointPath = join(dir, 'checkpoint.json');
    const result = resume
      ? await runner.resume(workflow, { input }, { checkpoint: readJson(checkpointPath) })
      : await runner.run(workflow, { input });
    assert.equal(result.status, 'succeeded', 'Omega did not complete the workflow');
    const report = readJson(join(dir, 'local-review.json'));
    if (!existsSync(join(dir, 'report.json'))) atomicJson(join(dir, 'report.json'), report);
    return readJson(join(dir, 'report.json'));
  } finally {
    release();
  }
}

function startChild(resume) {
  const child = fork(script, resume ? ['_resume-worker'] : ['_drill-worker'], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', NODE_OPTIONS: '' },
  });
  const exit = new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return { child, exit };
}

async function drill(dir, manualKill) {
  const first = startChild(false);
  let timeout;
  try {
    await Promise.race([
      new Promise((ready, reject) => {
        first.child.on('message', (message) => {
          if (message.kind === 'verifier-ready') ready();
        });
        timeout = setTimeout(() => reject(new Error('Verifier drill boundary timed out')), 210_000);
      }),
      first.exit.then((result) => { throw new Error('Worker exited before the verifier ' + JSON.stringify(result)); }),
    ]);

    const checkpoint = readJson(join(dir, 'checkpoint.json'));
    assert.deepEqual(checkpoint.completedNodeIds, ['input', 'probe', 'repair']);
    assert.deepEqual(checkpoint.nextNodeIds, ['verifier']);
    atomicJson(join(dir, 'checkpoint-before-kill.json'), checkpoint);
    if (manualKill) {
      console.log('Checkpoint saved. In another terminal, run:');
      console.log(`kill -KILL ${first.child.pid}`);
      await first.exit;
    }
  } finally {
    clearTimeout(timeout);
    if (first.child.exitCode === null && first.child.signalCode === null) first.child.kill('SIGKILL');
  }
  assert.deepEqual(await first.exit, { code: null, signal: 'SIGKILL' });
  releaseKilledWorker(dir, first.child.pid);
  emit(dir, { kind: 'worker.killed', workerPid: first.child.pid, signal: 'SIGKILL' });

  const second = startChild(true);
  assert.deepEqual(await second.exit, { code: 0, signal: null });
  assert.notEqual(second.child.pid, first.child.pid);
  const stageStarts = readEvents(dir).filter(({ kind }) => kind === 'stage.started');
  assert.deepEqual(stageStarts.map(({ stage }) => stage), ['probe', 'repair', 'verifier', 'local-review']);
  assert.equal(stageStarts[0].pid, first.child.pid);
  assert.equal(stageStarts[1].pid, first.child.pid);
  assert.equal(stageStarts[2].pid, second.child.pid);
  const counts = Object.fromEntries(stageStarts.map(({ stage }) => [stage, 1]));
  const result = { killedPid: first.child.pid, resumedPid: second.child.pid, signal: 'SIGKILL', counts, resumedAt: 'verifier' };
  atomicJson(join(dir, 'drill.json'), result);
  return result;
}

function initialize(dir, values) {
  const caseName = values.case ?? 'radio';
  assert.ok(cases.has(caseName), 'Unknown case');
  if (caseName === 'repeat') {
    const prior = readJson(join(artifactPath(process.env.TAB_SHIFT_CREW_PRIOR_DIR), 'report.json'));
    assert.equal(prior.case, 'radio');
    assert.equal(prior.probe.outcome, 'reproduced');
    assert.equal(prior.probe.preimageSha256, originalSha);
  }
  const baseSha = git(root, ['rev-parse', 'HEAD']);
  mkdirSync(dir, { mode: 0o700 });
  atomicJson(join(dir, 'input.json'), {
    case: caseName, mode: values.live ? 'live' : 'scripted', baseSha,
    startedAt: new Date().toISOString(),
  });
}

async function bindGate(dir, pr, gateFile) {
  const release = acquireRun(dir);
  try {
    const local = readJson(join(dir, 'local-review.json'));
    let evidence = null;
    if (pr !== undefined) {
      if (local.mode === 'live' && local.verifier.status === 'verified') {
        evidence = await verifyCloudGate({ pullRequest: Number(pr), candidateSha: local.verifier.candidateSha });
        atomicJson(join(dir, 'live-gate.json'), evidence);
      }
    } else {
      const path = artifactPath(process.env.TAB_SHIFT_CREW_GATE_FILE, { kind: 'file' });
      if (gateFile && resolve(gateFile) !== path) throw new Error('The argument must match TAB_SHIFT_CREW_GATE_FILE');
      evidence = readJson(path);
    }
    const report = ensureCompleted(local, evidence);
    const candidateReady = report.decision === 'ready-for-review';
    atomicJson(join(dir, 'report.json'), report);
    emit(dir, { kind: 'gate.checked', candidateReady });
    if (pr !== undefined) {
      console.log(candidateReady ? 'Exact candidate is ready for review' : `Candidate held: ${report.reason}`);
      if (!candidateReady) process.exitCode = 1;
    } else {
      console.log('Review receipt available');
    }
  } finally {
    release();
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      live: { type: 'boolean' }, case: { type: 'string' }, prior: { type: 'string' },
      pr: { type: 'string' }, 'manual-kill': { type: 'boolean' },
    },
  });
  const [command, target, gateFile] = positionals;
  if (values['manual-kill'] && command !== 'drill') throw new Error('--manual-kill requires drill');
  if (values.pr !== undefined &&
      (command !== 'gate' || gateFile || !/^[1-9][0-9]*$/.test(values.pr) || !Number.isSafeInteger(Number(values.pr)))) {
    throw new Error('--pr requires gate, a positive PR number, and no gate-file argument');
  }
  const dir = artifactPath(process.env.TAB_SHIFT_CREW_RUN_DIR, {
    create: command === 'run' || command === 'drill',
  });
  if (target && resolve(target) !== dir) throw new Error('The argument must match TAB_SHIFT_CREW_RUN_DIR');
  if (values.prior && resolve(values.prior) !== artifactPath(process.env.TAB_SHIFT_CREW_PRIOR_DIR)) {
    throw new Error('The --prior argument must match TAB_SHIFT_CREW_PRIOR_DIR');
  }
  if (command === '_drill-worker' || command === '_resume-worker') {
    assert.ok(process.send, 'Internal command requires a parent');
    await worker(dir, { pauseVerifier: command === '_drill-worker', resume: command === '_resume-worker' });
  } else if (command === 'resume') {
    if (!existsSync(join(dir, 'report.json'))) await worker(dir, { resume: true });
    console.log('Review receipt available');
  } else if (command === 'gate') {
    await bindGate(dir, values.pr, gateFile);
  } else {
    assert.ok(command === 'run' || command === 'drill', 'Unknown command');
    initialize(dir, values);
    if (command === 'drill') {
      await drill(dir, values['manual-kill']);
      console.log('Restart drill complete');
    } else {
      await worker(dir);
      console.log('Review receipt available');
    }
  }
}

await main();
