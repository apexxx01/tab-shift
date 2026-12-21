import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
    calls, shiftDir, setElapsed: (value) => { elapsed = value; },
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

async function previousWatch(t, length, { torn = false } = {}) {
  const source = await setup(t);
  await runWatch(source.args, source.dependencies);
  const journal = join(source.shiftDir, 'events.jsonl');
  const records = (await readFile(journal, 'utf8')).trimEnd().split('\n');
  const prefix = records.slice(0, length).join('\n') + '\n' + (torn ? '{"kind":"observation-finish' : '');
  await writeFile(journal, prefix);
  const output = join(dirname(source.shiftDir), 'continuation');
  source.calls.length = 0;
  return {
    ...source, journal, prefix, records,
    continuation: { ...source.args, shiftDir: output, resumeFrom: source.shiftDir },
    resumedDependencies: { ...source.dependencies, isWriterAlive: () => false },
  };
}

test('continuation keeps completed slots, skips interrupted and missed slots, and never qualifies', async (t) => {
  const source = await previousWatch(t, 4, { torn: true });
  source.setElapsed(37 * minute);
  const resumed = await runWatch(source.continuation, source.resumedDependencies);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.qualifyingWindow, false);
  assert.equal(resumed.decision, 'held');
  assert.equal(resumed.coverage.monotonicMs, null);
  assert.deepEqual(resumed.observations.slice(0, 3).map(slot => slot.reasons), [[], ['observation-interrupted'], ['observation-missed']]);
  assert.equal(resumed.observations[0].browser.receiptOrigin, 'shift');
  assert.equal(resumed.observations[1].finishedAtUtc, null);
  assert.equal(resumed.observations[2].startedAtUtc, null);
  assert.equal(resumed.observations[3].startedAtUtc, '2026-12-18T10:45:00.000Z');
  assert.equal(source.calls[0].args[1], join(source.continuation.shiftDir, 'observation-04'));
  assert.equal(source.calls.filter(({ script }) => script === 'crew/observe.mjs').length, 23);
  assert.equal(await readFile(source.journal, 'utf8'), source.prefix);
  assert.match(await readFile(join(source.continuation.shiftDir, 'events.jsonl'), 'utf8'), /"ignoredTornTail":true/);
  const duplicate = join(dirname(source.shiftDir), 'duplicate');
  await assert.rejects(runWatch({ ...source.continuation, shiftDir: duplicate }, source.resumedDependencies), /already has a continuation/);
  await assert.rejects(access(duplicate), { code: 'ENOENT' });
});

test('continuation rejects a live writer, changed repair receipt, and finalized source', async (t) => {
  const source = await previousWatch(t, 3);
  source.setElapsed(15 * minute);
  await assert.rejects(runWatch(source.continuation, { ...source.dependencies, isWriterAlive: () => true }), /still running/);
  const report = join(source.args.completedDir, 'report.json');
  await writeFile(report, (await readFile(report, 'utf8')) + '\n');
  await assert.rejects(runWatch(source.continuation, source.resumedDependencies), /does not match/);
  await writeFile(report, (await readFile(report, 'utf8')).trimEnd());
  await writeFile(source.journal, source.records.join('\n') + '\n');
  await assert.rejects(runWatch(source.continuation, source.resumedDependencies), /already closed/);
  assert.deepEqual(source.calls, []);
});

test('resuming after the final slot holds the watch without running another child', async (t) => {
  const source = await previousWatch(t, 3);
  source.setElapsed(7 * hour);
  const report = await runWatch(source.continuation, source.resumedDependencies);
  assert.deepEqual(source.calls, []);
  assert.deepEqual(report.counts, { repairs: 1, stable: 1, held: 25, expected: 26 });
  assert.ok(report.reasons.includes('watch-resumed'));
  assert.equal(report.decision, 'held');
});

test('a short live rehearsal has three slots and cannot qualify', async (t) => {
  const { args, dependencies, calls } = await setup(t);
  const report = await runWatch({ ...args, rehearsal: true }, dependencies);
  assert.equal(report.rehearsal, true);
  assert.equal(report.qualifyingWindow, false);
  assert.deepEqual(report.reasons, ['rehearsal-window']);
  assert.deepEqual(calls.filter(({ script }) => script === 'crew/observe.mjs').map(({ elapsed }) => elapsed), [0, minute, 2 * minute]);
});
