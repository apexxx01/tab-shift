import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const directory = new URL('./2026-12-19-qualifying/', import.meta.url);
const read = name => readFileSync(new URL(name, directory), 'utf8');
const log = name => read(name).trim().split('\n').map(line => JSON.parse(line));
const hash = /^[a-f0-9]{64}$/;
const proof = JSON.parse(read('run-proof.json'));
const launch = log('launch.jsonl');
const watch = log('watch.jsonl');
const drill = log('restart-drill.jsonl');
const candidate = proof.candidate;

assert.match(candidate, /^[a-f0-9]{40}$/);
assert.equal(proof.gate.checkHeadSha, candidate);
assert.equal(proof.gate.qualityGateStatus, 'OK');
assert.equal(proof.gate.checkConclusion, 'success');
for (const name of ['live-candidate-verified', 'draft-created', 'exact-candidate-gate-passed', 'unattended-watch-starting']) {
  assert.equal(launch.find(event => event.event === name)?.candidateSha, candidate, name);
}

const start = watch.at(0);
const end = watch.at(-1);
const starts = watch.filter(event => event.kind === 'observation-started');
const checks = watch.filter(event => event.kind === 'observation-finished');
const recorded = proof.qualifying.slots;
assert.equal(start.kind, 'shift-started');
assert.equal(start.pullRequest, 10);
assert.equal(start.smoke, false);
assert.equal(start.candidateSha, candidate);
assert.equal(start.cadenceMs, 900_000);
assert.equal(start.watchDuration, 22_500_000);
assert.equal(end.kind, 'shift-finished');
assert.equal(end.status, 'completed');
assert.equal(end.decision, 'ready-for-review');
assert.equal(starts.length, 26);
assert.equal(checks.length, 26);
assert.equal(recorded.length, checks.length);
assert.equal(Date.parse(starts[25].startedAtUtc) - Date.parse(starts[0].startedAtUtc) >= start.watchDuration, true);
assert.equal(starts[25].startedElapsedMs - starts[0].startedElapsedMs >= start.watchDuration, true);
assert.deepEqual(proof.qualifying.counts, { repairs: 1, stable: 26, held: 0, expected: 26 });
assert.equal(proof.qualifying.qualifyingWindow, true);

function expectOutcomes(results, journey, status) {
  assert.deepEqual(results[journey].map(attempt => attempt.status), [status, status, status]);
}

for (const [index, check] of checks.entries()) {
  const begun = starts[index];
  const detail = recorded[index];
  assert.equal(begun.index, index);
  assert.equal(check.index, index);
  assert.equal(detail.index, index);
  assert.equal(check.scheduledMs, index * start.cadenceMs);
  assert.equal(begun.scheduledMs, check.scheduledMs);
  assert.equal(begun.startedAtUtc, check.startedAtUtc);
  assert.equal(check.startedAtUtc, detail.startedAt);
  assert.equal(check.finishedElapsedMs > check.startedElapsedMs, true);
  assert.deepEqual(check.reasons, []);
  assert.equal(check.gate.checkHeadSha, candidate);
  assert.equal(check.gate.qualityGateStatus, 'OK');
  assert.equal(check.gate.checkConclusion, 'success');
  assert.equal(check.gate.checkUrl, proof.gate.checkUrl);
  assert.match(check.browser.receiptSha256, hash);
  assert.match(check.browser.baselineReportSha256, hash);
  assert.match(check.browser.candidateReportSha256, hash);
  assert.equal(check.browser.baselineReportSha256, detail.baselineReportSha256);
  assert.equal(check.browser.candidateReportSha256, detail.candidateReportSha256);
  expectOutcomes(detail.baseline, 'keyboard', 'failed');
  expectOutcomes(detail.candidate, 'keyboard', 'passed');
  expectOutcomes(detail.baseline, 'pointer', 'passed');
  expectOutcomes(detail.candidate, 'pointer', 'passed');
}

const checkpoint = drill.findIndex(event => event.kind === 'checkpoint.saved' && event.next.includes('verifier'));
const kill = drill.findIndex(event => event.kind === 'worker.killed' && event.signal === 'SIGKILL');
const resume = drill.findIndex(event => event.kind === 'worker.resumed');
assert.ok(checkpoint >= 0 && checkpoint < kill && kill < resume);
assert.equal(drill[kill].at, proof.restart.killedAt);
assert.equal(drill[resume].at, proof.restart.resumedAt);
assert.deepEqual(
  drill.slice(resume).filter(event => event.kind === 'stage.started').map(event => event.stage),
  ['verifier', 'local-review'],
);
for (const stage of ['probe', 'repair', 'verifier', 'local-review']) {
  assert.equal(drill.filter(event => event.kind === 'stage.started' && event.stage === stage).length, 1);
}

console.log('6h 15m recorded. 26 stable observations, zero holds, 312 browser executions.');
console.log(`Exact candidate ${candidate}: SonarQube OK on all 26 observations.`);
console.log('Separate live SIGKILL drill: checkpoint preserved, verifier and review resumed, no repeated probe or repair.');

const recovery = JSON.parse(readFileSync(new URL('./2026-12-21-watch-rehearsal.json', import.meta.url), 'utf8'));
assert.equal(recovery.candidateSha, candidate);
assert.equal(recovery.stopSignal, 'SIGKILL');
assert.equal(recovery.replacementProcess, true);
assert.equal(recovery.sourceJournalUnchanged, true);
assert.match(recovery.sourceJournalSha256, hash);
assert.equal(recovery.retainedObservations, 1);
assert.deepEqual(recovery.observations.map(({ gate }) => gate), ['OK', 'OK', 'OK']);
assert.deepEqual(recovery.observations.map(({ evidence }) => evidence), ['retained', 'new', 'new']);
assert.equal(recovery.qualifyingWindow, false);
assert.equal(recovery.decision, 'held');
console.log('Live coordinator rehearsal: retained one check after SIGKILL, ran two new checks, held the resumed watch.');
