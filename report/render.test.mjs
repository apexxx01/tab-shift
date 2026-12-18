import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { renderMorningReport } from './render.mjs';

const sha = 'a'.repeat(40);
const caseFixture = {
  name: 'Contact preference radio group',
  decision: 'ready',
  before: { focus: 'Contact name → Tab → Submit', trace: 'browser/before.zip' },
  after: { focus: 'Contact name → Tab → Email', trace: 'browser/after.zip', status: 'passed' },
  pointer: { before: 'passed', after: 'passed' },
  verifier: 'passed',
  eventCheck: { status: 'passed', href: 'events-check.json' },
  tirion: { provider: 'Ollama', href: 'tirion/receipt.json' },
  candidate: { sha, diff: 'candidate.diff' },
  cloud: {
    repository: 'apexxx01/tab-shift', projectKey: 'apexxx01_tab-shift', pullRequest: 1,
    candidateSha: sha, checkHeadSha: sha, qualityGateStatus: 'OK', checkConclusion: 'success',
    checkUrl: 'https://github.com/apexxx01/tab-shift/runs/123',
  },
};

test('renders evidenced readiness, the observed journeys and separate receipts', () => {
  const html = renderMorningReport({
    shift: { id: 'live-1', startedAt: '2026-12-18T01:00:00Z', finishedAt: '2026-12-18T07:00:00Z', log: 'events.jsonl' },
    drill: { id: 'drill-2', log: 'drill/events.jsonl', savedProbe: true, resumedReviewer: true, probeExecutions: 1 },
    cases: [caseFixture],
  });
  assert.match(html, /Ready for review<\/dt><dd>1/);
  assert.match(html, /06:30:00<\/time> to <time[^>]+>18 Dec 2026, 12:30:00<\/time> IST/);
  assert.match(html, /Tab → Submit/);
  assert.match(html, /Tab → Email/);
  assert.match(html, /Before Passed · After Passed/);
  assert.match(html, /Unattended shift<\/dt>\s+<dd><code>live-1/);
  assert.match(html, /Restart drill<\/dt>\s+<dd><code>drill-2/);
  assert.match(html, /Probe saved · Reviewer resumed · Probe executions 1/);
});

test('holds claims with missing or stale evidence and escapes unsafe values', () => {
  const html = renderMorningReport({
    cases: [
      { ...caseFixture, cloud: { ...caseFixture.cloud, checkHeadSha: 'b'.repeat(40) } },
      { ...caseFixture, eventCheck: { status: 'passed' } },
      { ...caseFixture, verifier: 'failed', after: { ...caseFixture.after, focus: '<script>alert(1)</script>' } },
      {
        ...caseFixture, name: 'Contact <button>', eventCheck: { status: 'passed', href: 'javascript:alert(1)' },
        tirion: { provider: 'Ollama', href: '//outside.test/receipt.json' },
        candidate: { sha, diff: '../outside.diff' },
      },
    ],
  });
  assert.match(html, /Ready for review<\/dt><dd>0/);
  assert.match(html, /Held<\/dt><dd>4/);
  assert.match(html, /lacks a passing SonarQube Cloud check/);
  assert.match(html, /required event check has not passed/);
  assert.match(html, /unchanged browser verification is incomplete/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Contact &lt;button&gt;/);
  assert.doesNotMatch(html, /<script|href="(?:javascript:|\/\/|[^"]*\.\.\/)/i);
});

test('CLI writes the report beside its JSON in the supplied run directory', async () => {
  const runDir = await mkdtemp(join(tmpdir(), 'tab-shift-report-'));
  try {
    const file = fileURLToPath(new URL('./render.mjs', import.meta.url));
    await writeFile(join(runDir, 'morning-report.json'), JSON.stringify({ cases: [] }));
    await promisify(execFile)(process.execPath, [file], {
      env: { ...process.env, TAB_SHIFT_ARTIFACT_ROOT: join(runDir, '..'), TAB_SHIFT_REPORT_DIR: runDir },
    });
    assert.deepEqual((await readdir(runDir)).sort(), ['morning-report.html', 'morning-report.json']);
    assert.match(await readFile(join(runDir, 'morning-report.html'), 'utf8'), /No cases recorded/);
  } finally {
    await rm(runDir, { recursive: true });
  }
});
