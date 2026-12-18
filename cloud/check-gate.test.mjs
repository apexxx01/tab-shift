import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyCloudGate } from './check-gate.mjs';

const sha = '5546d2721f86728c98b94e6efe2fb03b3a4b1262';
const otherSha = 'a'.repeat(40);
const repository = 'apexxx01/tab-shift';
const projectKey = 'apexxx01_tab-shift';
const checkUrl = 'https://github.com/apexxx01/tab-shift/runs/154923577527';
const pull = {
  head: { sha, ref: 'repair/radio-tab-entry', repo: { full_name: repository } },
  base: { repo: { full_name: repository } },
};
const check = {
  name: 'SonarCloud Code Analysis',
  app: { id: 12526, slug: 'sonarqubecloud' },
  head_sha: sha,
  status: 'completed',
  conclusion: 'success',
  html_url: checkUrl,
};
const gate = {
  status: 'OK',
  conditions: [{ status: 'OK', metricKey: 'new_reliability_rating' }],
};

function fixture({
  first = pull, last = pull, checks = [check], totalCount = checks.length, projectStatus = gate,
} = {}) {
  const calls = [];
  let pullReads = 0;
  return {
    calls,
    verify: (candidateSha = sha, pullRequest = 1) => verifyCloudGate({
      candidateSha,
      pullRequest,
      githubGet: async (path) => {
        const url = new URL(path, 'https://api.github.com/');
        if (url.pathname === '/repos/apexxx01/tab-shift/pulls/1') {
          calls.push('pull');
          return ++pullReads === 1 ? first : last;
        }
        assert.equal(url.pathname, '/repos/' + repository + '/commits/' + sha + '/check-runs');
        assert.equal(url.searchParams.get('check_name'), check.name);
        assert.equal(url.searchParams.get('filter'), 'latest');
        calls.push('checks');
        return { check_runs: checks, total_count: totalCount };
      },
      sonarGet: async (number) => {
        assert.equal(number, 1);
        calls.push('sonar');
        return { projectStatus };
      },
    }),
  };
}

test('returns exact-SHA evidence and re-reads the PR after Sonar', async () => {
  const { calls, verify } = fixture();
  assert.deepEqual(await verify(), {
    repository, projectKey, pullRequest: 1, candidateSha: sha,
    checkHeadSha: sha, qualityGateStatus: 'OK', checkConclusion: 'success', checkUrl,
  });
  assert.deepEqual(calls, ['pull', 'checks', 'sonar', 'pull']);
});

test('holds invalid input before making external calls', async () => {
  for (const [candidateSha, pullRequest] of [['5546d27', 1], [sha, 0], [sha, 1.5]]) {
    const { calls, verify } = fixture();
    assert.ok((await verify(candidateSha, pullRequest)).detail);
    assert.deepEqual(calls, []);
  }
});

test('holds a stale candidate before reading the check or Sonar', async () => {
  const { calls, verify } = fixture({ first: { ...pull, head: { ...pull.head, sha: otherSha } } });
  assert.ok((await verify()).detail);
  assert.deepEqual(calls, ['pull']);
});

test('holds changes to PR identity observed after the Sonar read', async () => {
  for (const last of [
    { ...pull, head: { ...pull.head, sha: otherSha } },
    { ...pull, head: { ...pull.head, ref: 'other-branch' } },
    { ...pull, head: { ...pull.head, repo: { full_name: 'fork/tab-shift' } } },
    { ...pull, base: { repo: { full_name: 'fork/tab-shift' } } },
  ]) {
    const { calls, verify } = fixture({ last });
    const result = await verify();
    assert.ok(result.detail);
    assert.equal(result.qualityGateStatus, 'OK');
    assert.deepEqual(calls, ['pull', 'checks', 'sonar', 'pull']);
  }
});

test('holds foreign, stale, pending, unsuccessful and ambiguous checks before reading Sonar', async () => {
  for (const checks of [
    [{ ...check, app: { id: 999, slug: check.app.slug } }],
    [{ ...check, app: { id: check.app.id, slug: 'another-app' } }],
    [{ ...check, head_sha: otherSha }],
    [{ ...check, status: 'in_progress' }],
    [{ ...check, conclusion: 'failure' }],
    [{ ...check, html_url: '' }],
    [check, check],
  ]) {
    const { calls, verify } = fixture({ checks });
    assert.ok((await verify()).detail);
    assert.deepEqual(calls, ['pull', 'checks']);
  }
});

test('holds an incomplete GitHub check response', async () => {
  const { calls, verify } = fixture({ totalCount: 2 });
  assert.ok((await verify()).detail);
  assert.deepEqual(calls, ['pull', 'checks']);
});

test('holds a failed or incomplete Sonar gate', async () => {
  for (const projectStatus of [
    { ...gate, status: 'ERROR' },
    { ...gate, conditions: [] },
    { ...gate, conditions: [{ status: 'OK' }] },
    { ...gate, conditions: [{ status: 'ERROR', metricKey: 'new_reliability_rating' }] },
  ]) {
    const { calls, verify } = fixture({ projectStatus });
    assert.ok((await verify()).detail);
    assert.deepEqual(calls, ['pull', 'checks', 'sonar', 'pull']);
  }
});

test('holds a Sonar transport error without exposing its response', async () => {
  const result = await verifyCloudGate({
    pullRequest: 1,
    candidateSha: sha,
    githubGet: async (path) => path.includes('/pulls/') ? pull : { check_runs: [check] },
    sonarGet: async () => {
      throw new Error('private response payload');
    },
  });
  assert.match(result.detail, /sonar/i);
  assert.doesNotMatch(JSON.stringify(result), /private response payload/);
});

test('binds an overnight branch name to the exact verified head', async () => {
  const overnight = { ...pull, head: { ...pull.head, ref: `repair/overnight-${sha.slice(0, 12)}` } };
  const mismatch = { ...overnight, head: { ...overnight.head, ref: `repair/overnight-${otherSha.slice(0, 12)}` } };
  assert.equal((await fixture({ first: overnight, last: overnight }).verify()).qualityGateStatus, 'OK');
  assert.match((await fixture({ first: mismatch, last: mismatch }).verify()).detail, /head branch/);
});
