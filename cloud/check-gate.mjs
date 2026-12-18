import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { readCloud } from './read-cloud.mjs';

const execFileAsync = promisify(execFile);
const repository = 'apexxx01/tab-shift';
const projectKey = 'apexxx01_tab-shift';
const timeout = 15_000;

async function getGitHub(path) {
  const args = ['api', '--hostname', 'github.com', '--method', 'GET', path];
  const { stdout } = await execFileAsync('gh', args, { timeout });
  return JSON.parse(stdout);
}

async function getSonar(pullRequest) {
  const url = new URL('https://sonarcloud.io/api/qualitygates/project_status');
  url.search = new URLSearchParams({ projectKey, pullRequest }).toString();
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error('Sonar quality gate request failed');
  return response.json();
}

export async function verifyCloudGate({
  pullRequest = null,
  candidateSha = null,
  githubGet = getGitHub,
  sonarGet = getSonar,
} = {}) {
  const evidence = {
    repository,
    projectKey,
    pullRequest,
    candidateSha,
    checkHeadSha: null,
    qualityGateStatus: null,
    checkConclusion: null,
    checkUrl: null,
  };

  if (!Number.isSafeInteger(pullRequest) || pullRequest < 1) {
    return { ...evidence, detail: 'Pull request must be a positive integer' };
  }
  if (typeof candidateSha !== 'string' || !/^[a-f0-9]{40}$/.test(candidateSha)) {
    return { ...evidence, detail: 'Candidate must be a full lowercase Git SHA' };
  }

  const detail = await readCloud(evidence, githubGet, sonarGet);
  return detail ? { ...evidence, detail } : evidence;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , number, candidateSha, ...extra] = process.argv;
  const pullRequest = /^[1-9][0-9]*$/.test(number ?? '') && extra.length === 0
    ? Number(number)
    : null;
  const result = await verifyCloudGate({ pullRequest, candidateSha });
  if (process.argv.length !== 4) {
    result.detail = 'Usage: node cloud/check-gate.mjs <pr-number> <candidate-sha>';
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.detail ? 1 : 0;
}
