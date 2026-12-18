import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { evaluateCloud } from './cloud.mjs';
import { applyControl, createFixture, inspectChange, relativePath } from './radio.mjs';
import { acquireRun, atomicJson, readJson } from './storage.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tab-shift-crew-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('only the trusted app receipt for the exact candidate can pass Cloud review', () => {
  const sha = 'a'.repeat(40);
  const evidence = {
    repository: 'apexxx01/tab-shift', projectKey: 'apexxx01_tab-shift',
    pullRequest: 1, candidateSha: sha, checkHeadSha: sha, qualityGateStatus: 'OK',
    checkConclusion: 'success', checkUrl: 'https://github.com/apexxx01/tab-shift/runs/1',
  };
  assert.equal(evaluateCloud(evidence, sha), 'cloud-gate-passed');
  assert.equal(evaluateCloud(null, sha), 'cloud-gate-missing');
  assert.equal(evaluateCloud({ ...evidence, checkHeadSha: 'b'.repeat(40) }, sha), 'cloud-gate-sha-mismatch');
  assert.equal(evaluateCloud({ ...evidence, checkConclusion: 'neutral' }, sha), 'cloud-gate-not-passed');
  assert.equal(evaluateCloud({ ...evidence, qualityGateStatus: 'ERROR' }, sha), 'cloud-gate-not-passed');
  assert.equal(evaluateCloud({ ...evidence, pullRequest: 0 }, sha), 'cloud-gate-invalid');
  assert.equal(evaluateCloud({ ...evidence, checkUrl: 'http://github.com' }, sha), 'cloud-gate-invalid');
});

test('independent scope verifier permits only the scoped JSX change', (t) => {
  const work = scratch(t);
  createFixture(work);
  assert.throws(() => inspectChange(work));
  applyControl(work);
  const approved = inspectChange(work);
  const candidate = join(work, relativePath);
  writeFileSync(candidate, approved.replace('selected || (idx === 0', 'selected || (idx===0'));
  assert.equal(inspectChange(work), readFileSync(candidate, 'utf8'));
  writeFileSync(candidate, approved + '\n');
  assert.throws(() => inspectChange(work));
  writeFileSync(candidate, approved);
  writeFileSync(join(work, 'unrelated.ts'), '');
  assert.throws(() => inspectChange(work));
});

test('run lock serializes writers and checkpoint replaces previous snapshot', (t) => {
  const dir = scratch(t);
  const release = acquireRun(dir);
  assert.throws(() => acquireRun(dir), /locked/);
  const state = join(dir, 'checkpoint.json');
  atomicJson(state, { completed: ['probe'] });
  atomicJson(state, { completed: ['probe', 'repair'] });
  assert.deepEqual(readJson(state), { completed: ['probe', 'repair'] });
  release();
  acquireRun(dir)();
});
