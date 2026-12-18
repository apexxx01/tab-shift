import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineTool, defineWorkflow, inputStep, outputStep,
} from '@future-agi/omega-core';
import { artifactPath } from './artifact-paths.mjs';
import { buildProvider } from './provider.mjs';
import {
  createFixture, fixturePrefix, git, gitBytes, inspectChange, originalSha, relativePath, runBrowser, sha256, upstream,
} from './radio.mjs';
import { atomicJson, emit, readJson } from './storage.mjs';

function checkedCandidate(runDir, report, fixture) {
  const { candidate, candidateSha, postimageSha256 } = report.verifier;
  assert.match(candidate, /^candidate-[a-f0-9-]{36}$/);
  assert.match(candidateSha, /^[a-f0-9]{40}$/);
  assert.match(report.baseSha, /^[a-f0-9]{40}$/);
  assert.match(postimageSha256, /^[a-f0-9]{64}$/);
  const checkout = join(runDir, candidate);
  assert.ok(lstatSync(checkout).isDirectory(), 'Candidate checkout is missing');
  assert.equal(git(checkout, ['rev-parse', 'HEAD']), candidateSha);
  assert.equal(git(checkout, ['rev-parse', 'HEAD^']), report.baseSha);
  assert.equal(git(checkout, ['status', '--porcelain']), '', 'Candidate checkout has changes');
  const source = join(fixturePrefix, relativePath);
  assert.equal(git(checkout, ['diff', '--name-only', report.baseSha, candidateSha]), source);
  const contents = gitBytes(checkout, ['show', candidateSha + ':' + source]);
  assert.equal(sha256(contents), postimageSha256);
  writeFileSync(join(fixture, relativePath), contents);
  inspectChange(fixture);
}

async function observe(runDir, dir) {
  const report = readJson(join(runDir, 'report.json'));
  assert.equal(report.mode, 'live', 'Observation requires the completed live repair');
  assert.equal(report.verifier.status, 'verified', 'Observation requires verified candidate bytes');
  assert.equal(report.probe.preimageSha256, originalSha);
  assert.equal(report.fixtureRevision, upstream);

  mkdirSync(dir, { mode: 0o700 });
  process.env.OMEGA_TOOL_JOURNAL_DIR = join(dir, 'omega-journal');
  const start = new Date();
  const started = performance.now();
  const baselineDir = join(dir, 'baseline-fixture');
  const candidateDir = join(dir, 'candidate-fixture');
  createFixture(baselineDir);
  createFixture(candidateDir);

  const output = {
    omegaVersion: '1.5.0', mode: 'live', candidateSha: report.verifier.candidateSha,
    postimageSha256: report.verifier.postimageSha256, startedAt: start.toISOString(),
  };

  try {
    checkedCandidate(runDir, report, candidateDir);
  } catch {
    return finish(dir, started, { ...output, status: 'held', reason: 'candidate-checkout-drift' });
  }

  const provider = buildProvider({ mode: 'live', emit: (event) => emit(dir, event) });
  const registry = new ToolRegistry();
  const stages = [
    { id: 'probe', name: 'Keyboard probe', tool: 'run_probe', fixture: baselineDir, label: 'baseline' },
    { id: 'verifier', name: 'Independent verifier', tool: 'run_verifier', fixture: candidateDir, label: 'candidate' },
  ];
  const agents = stages.map(({ id, name, tool, fixture, label }) => {
    registry.register(defineTool({
      name: tool,
      description: 'Run the unchanged keyboard and pointer journey',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        const browser = await runBrowser(fixture, join(dir, label + '-browser'));
        atomicJson(join(dir, label + '.json'), browser);
        return browser;
      },
    }));
    return {
      id, name, model: provider.id, tools: [tool],
      instructions: 'Use the pinned browser journey and describe the observed outcomes.',
    };
  });
  const workflow = defineWorkflow({
    id: 'tab-shift-observation',
    name: 'Tab Shift observation',
    steps: [
      inputStep(),
      agentStep('probe', agents[0], { input: 'Observe the baseline behavior.' }),
      agentStep('verifier', agents[1], { input: 'Independently observe the verified candidate.' }),
      outputStep(),
    ],
  }).workflow;
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ providers: new ProviderRegistry().register(provider), tools: registry, maxModelCalls: 2 }),
    agents,
    durability: 'sync',
    onCheckpoint(checkpoint) { atomicJson(join(dir, 'checkpoint.json'), checkpoint); },
  });
  const result = await runner.run(workflow, { input: { candidateSha: report.verifier.candidateSha } });
  if (result.status !== 'succeeded') {
    return finish(dir, started, { ...output, status: 'held', reason: 'omega-observation-failed' });
  }
  const baseline = readJson(join(dir, 'baseline.json'));
  const candidate = readJson(join(dir, 'candidate.json'));
  const summaries = Object.fromEntries(result.steps
    .filter(({ nodeId }) => nodeId === 'probe' || nodeId === 'verifier')
    .map(({ nodeId, output: stepOutput }) => [nodeId, stepOutput.content]));
  const stable = baseline.outcome === 'reproduced' && candidate.outcome === 'passed' &&
    typeof summaries.probe === 'string' && summaries.probe.length > 0 &&
    typeof summaries.verifier === 'string' && summaries.verifier.length > 0;
  return finish(dir, started, {
    ...output, workflowRunId: result.id,
    status: stable ? 'stable' : 'held', reason: stable ? 'browser-observation-matches' : 'browser-observation-drift',
    baseline, candidate, agents: summaries,
  });
}

function finish(dir, started, result) {
  const receipt = { ...result, finishedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started) };
  atomicJson(join(dir, 'observation.json'), receipt);
  return receipt;
}

const [runDir, target] = process.argv.slice(2);
const input = artifactPath(process.env.TAB_SHIFT_CREW_RUN_DIR);
const output = artifactPath(process.env.TAB_SHIFT_CREW_OBSERVATION_DIR, { create: true });
if (runDir && resolve(runDir) !== input) throw new Error('The argument must match TAB_SHIFT_CREW_RUN_DIR');
if (target && resolve(target) !== output) throw new Error('The argument must match TAB_SHIFT_CREW_OBSERVATION_DIR');
await observe(input, output);
console.log('Observation receipt available');
