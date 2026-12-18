import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runWatch, trustedWatchPaths } from './watch.mjs';

const sha = 'a'.repeat(40);
const changedSha = 'b'.repeat(40);
const hash = 'c'.repeat(64);
const start = Date.parse('2026-12-18T10:00:00Z');
const hour = 60 * 60 * 1000;
const minute = 60 * 1000;
const browser = (outcome) => ({
  outcome,
  reportSha256: hash,
  keyboard: Array.from({ length: 3 }, () => ({ status: outcome === 'reproduced' ? 'failed' : 'passed' })),
  pointer: Array.from({ length: 3 }, () => ({ status: 'passed' })),
});

async function setup(t, { candidateSha = sha, receiptFor, gateFor, onSleep } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tab-shift-watch-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const completedDir = join(root, 'completed');
  const shiftDir = join(root, 'shift');
  await mkdir(completedDir);
  const live = {
    mode: 'live', case: 'radio',
    repair: { status: 'patched', provider: 'ollama', receipt: 'tirion/repair-00000000-0000-0000-0000-000000000000.json', postimageSha256: hash },
    verifier: { status: 'verified', candidateSha, postimageSha256: hash, after: browser('passed') },
    probe: browser('reproduced'),
  };
  await writeFile(join(completedDir, 'report.json'), JSON.stringify(live));
  let elapsed = 0;
  let checks = 0;
  const calls = [];
  const clock = {
    utcNow: () => start + elapsed,
    monotonicNow: () => elapsed,
    async sleep(ms, signal) {
      elapsed += ms + (onSleep?.(checks) ?? 0);
      signal.throwIfAborted();
    },
  };
  async function execute(script, args, { env }) {
    calls.push({ script, args, elapsed });
    if (script === 'crew/observe.mjs') {
      assert.equal(args[0], completedDir);
      const output = args[1];
      assert.equal(env.TAB_SHIFT_CREW_RUN_DIR, completedDir);
      assert.equal(env.TAB_SHIFT_CREW_OBSERVATION_DIR, output);
      checks++;
      const receipt = {
        mode: 'live', omegaVersion: '1.5.0', status: 'stable', candidateSha: sha, postimageSha256: hash,
        workflowRunId: 'workflow_run_00000000-0000-0000-0000-' + String(checks).padStart(12, '0'),
        baseline: browser('reproduced'), candidate: browser('passed'),
        agents: { probe: 'Baseline reproduced.', verifier: 'Candidate passed.' },
      };
      Object.assign(receipt, receiptFor?.(checks, receipt));
      await mkdir(output);
      await writeFile(join(output, 'observation.json'), JSON.stringify(receipt));
      elapsed += 12 * 1000;
      return { ok: true, stdout: 'Observation receipt available\n' };
    }
    assert.equal(script, 'cloud/check-gate.mjs');
    assert.deepEqual(args, ['1', sha]);
    const gate = {
      repository: 'apexxx01/tab-shift', projectKey: 'apexxx01_tab-shift',
      pullRequest: 1, candidateSha: sha, checkHeadSha: sha, qualityGateStatus: 'OK',
      checkConclusion: 'success', checkUrl: 'https://github.com/apexxx01/tab-shift/runs/17',
      ...gateFor?.(checks),
    };
    elapsed += 4 * 1000;
    return { ok: !gate.detail, stdout: JSON.stringify(gate) };
  }
  return {
    args: { completedDir, shiftDir, pullRequest: 1, candidateSha: sha },
    dependencies: { clock, execute },
    calls, shiftDir,
  };
}

test('runs all 26 observations without cadence drift and records a single repair', async (t) => {
  const { args, dependencies, calls, shiftDir } = await setup(t);
  const report = await runWatch(args, dependencies);
  assert.equal(report.decision, 'ready-for-review');
  assert.equal(report.qualifyingWindow, true);
  assert.deepEqual(report.counts, { repairs: 1, stable: 26, held: 0, expected: 26 });
  assert.equal(report.firstObservationUtc, '2026-12-18T10:00:00.000Z');
  assert.equal(report.lastObservationUtc, '2026-12-18T16:15:00.000Z');
  assert.deepEqual(report.coverage, { wallMs: 6 * hour + 15 * minute, monotonicMs: 6 * hour + 15 * minute });
  assert.deepEqual(calls.filter(({ script }) => script === 'crew/observe.mjs').map(({ elapsed }) => elapsed),
    Array.from({ length: 26 }, (_, index) => index * 15 * minute));
  const machineReport = join(shiftDir, 'morning-report.json');
  const before = await readFile(machineReport, 'utf8');
  assert.deepEqual(JSON.parse(before), report);
  assert.match(await readFile(join(shiftDir, 'morning-report.md'), 'utf8'), /26 stable/);
  const log = (await readFile(join(shiftDir, 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(log[0].kind, 'shift-started');
  assert.equal(log[1].kind, 'observation-started');
  assert.equal(log.at(-1).kind, 'shift-finished');
  await assert.rejects(runWatch(args, dependencies), { code: 'EEXIST' });
  assert.equal(await readFile(machineReport, 'utf8'), before);
});

test('holds the candidate after any failed browser retest, exact-SHA gate, or replayed agent run', async (t) => {
  const replayed = 'workflow_run_00000000-0000-0000-0000-000000000001';
  const { args, dependencies } = await setup(t, {
    receiptFor: (index) => index === 3 ? { status: 'held' } : index === 4 ? { workflowRunId: replayed } : {},
    gateFor: (index) => index === 2 ? { checkHeadSha: changedSha } : {},
  });
  const report = await runWatch(args, dependencies);
  assert.equal(report.qualifyingWindow, true);
  assert.equal(report.decision, 'held');
  assert.equal(report.counts.held, 3);
  assert.deepEqual(report.reasons, ['cloud-candidate-mismatch', 'browser-retest-held', 'observation-replayed']);
});

test('holds a run that has a different originating candidate', async (t) => {
  const { args, dependencies, calls } = await setup(t, { candidateSha: changedSha });
  const report = await runWatch(args, dependencies);
  assert.equal(report.status, 'failed');
  assert.equal(report.decision, 'held');
  assert.ok(report.reasons.includes('initial-live-candidate-mismatch'));
  assert.deepEqual(calls, []);
});

test('an interruption persists the first observation and a held morning report', async (t) => {
  const controller = new AbortController();
  const { args, dependencies, shiftDir } = await setup(t, { onSleep: () => controller.abort() });
  const report = await runWatch(args, { ...dependencies, signal: controller.signal });
  assert.equal(report.status, 'interrupted');
  assert.equal(report.qualifyingWindow, false);
  assert.equal(report.counts.stable, 1);
  assert.ok(report.reasons.includes('interrupted'));
  assert.match(await readFile(join(shiftDir, 'events.jsonl'), 'utf8'), /"status":"interrupted"/);
});

test('a clock gap or a one-observation smoke never qualifies', async (t) => {
  const gap = await setup(t, { onSleep: (checks) => checks === 1 ? 3 * minute : 0 });
  const delayed = await runWatch(gap.args, gap.dependencies);
  assert.equal(delayed.qualifyingWindow, false);
  assert.ok(delayed.reasons.includes('schedule-drift'));
  const quick = await setup(t);
  const smoke = await runWatch({ ...quick.args, smoke: true }, quick.dependencies);
  assert.equal(smoke.qualifyingWindow, false);
  assert.equal(smoke.decision, 'held');
  assert.deepEqual(smoke.reasons, ['smoke-window']);
  assert.equal(smoke.counts.stable, 1);
});

test('the CLI trusts only new artifact directories inside the configured root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tab-shift-custody-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  await mkdir(live);
  const env = {
    TAB_SHIFT_ARTIFACT_ROOT: root,
    TAB_SHIFT_WATCH_LIVE_DIR: live,
    TAB_SHIFT_WATCH_OUTPUT_DIR: join(root, 'watch'),
  };
  assert.deepEqual(await trustedWatchPaths(env), {
    completedDir: await realpath(live),
    shiftDir: join(await realpath(root), 'watch'),
  });
  await assert.rejects(trustedWatchPaths({ ...env, TAB_SHIFT_WATCH_OUTPUT_DIR: live }), /already exists/);
  await assert.rejects(trustedWatchPaths({ ...env, TAB_SHIFT_WATCH_OUTPUT_DIR: join(root, '../watch') }), /inside/);
  const linked = join(root, 'linked');
  await symlink(live, linked, 'dir');
  await assert.rejects(trustedWatchPaths({ ...env, TAB_SHIFT_WATCH_LIVE_DIR: linked }), /real directory/);
  await assert.rejects(trustedWatchPaths({ ...env, TAB_SHIFT_WATCH_OUTPUT_DIR: join(linked, 'watch') }), /real directory/);
});
