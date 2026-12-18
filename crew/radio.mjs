import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBrowserReport } from './browser-report.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const upstream = 'a26e7523507de0082460782a2fd6ffbf6e38f30c';
export const fixturePrefix = 'fixtures/apg-react';
export const relativePath = 'components/RadioGroup/RadioGroup.tsx';
const stylesheet = 'components/RadioGroup/RadioGroup.css';
const gitEnv = {
  PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
};
const original = 'tabIndex={selected ? 0 : -1}';
const control = 'tabIndex={selected || (idx === 0 && !options.some(option => option.value === current)) ? 0 : -1}';

const fixture = {
  LICENSE: 'c1e74410f3da9c3c72d4510f01d27df930d1fa1dcbfb116686ba268418975ccd',
  [stylesheet]: '32c04c8af8a8c70462cb52a0a28f718f7b8bf181df7f1cd371e635b3c9c90b87',
  [relativePath]: 'cbacf51c60f47f5c4b32c68d5fe377e228c0be4a210ecdd587126de10795ee49',
};

const harness = {
  'fixture.jsx': 'bb43dc8f4678ed447364e971bce118fd4b0a87d84723b45df016f13466c8eed2',
  'index.html': '02bc7ffcd86c10a0ef886b7c66cf54908b09761f4497077308608c20112b785d',
  'package.json': '814c5a9eaa66f39d63e6d38bbeeca05ca8d0d6efb07fe5904b2c0fb6afad5a0f',
  'package-lock.json': 'a7db3609433f9ccef6ede7c593fa0524b633fc0c61a8594964ed2ed25e34962a',
  'playwright.config.mjs': '37a1dce850d250c2f9163e6d4642850cb6855df1017163fc1aafc304c4fa538f',
  'run-case.sh': 'd4c1fe652a200f4a06b3914f09ec57f35a2ed629f14fad992d5770f0c7f42adc',
  'vite.config.mjs': 'd776519df5ae1baee509bf9d1bc60090ddcd4e732b4626480bc6c3e086838be7',
  'tests/radio.spec.mjs': 'ba014186fcdad0eccd6856b3b83237231d57ca231474b1325fed9e917a455dcd',
};

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const originalSha = fixture[relativePath];
export const gitBytes = (cwd, args) => execFileSync('/usr/bin/git', args, {
  cwd, env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
});
export const git = (cwd, args) => gitBytes(cwd, args).toString('utf8').trim();

function checkedRead(dir, file, expected) {
  const path = join(dir, file);
  assert.ok(lstatSync(path).isFile(), 'Expected a regular file for ' + file);
  const bytes = readFileSync(path);
  assert.equal(sha256(bytes), expected, 'Pinned hash mismatch for ' + file);
  return bytes;
}

export function createFixture(dir) {
  for (const [file, expected] of Object.entries(fixture)) {
    const bytes = checkedRead(join(root, fixturePrefix), file, expected);
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
  }
}

export function applyControl(dir) {
  const bytes = checkedRead(dir, relativePath, originalSha);
  writeFileSync(join(dir, relativePath), bytes.toString().replace(original, control));
}

export function inspectChange(workspace) {
  const files = readdirSync(workspace, { recursive: true, withFileTypes: true });
  const expectedDirectories = new Set(['components', 'components/RadioGroup']);
  for (const entry of files) {
    const file = join(entry.parentPath, entry.name).slice(workspace.length + 1);
    assert.ok(entry.isDirectory() ? expectedDirectories.has(file) : entry.isFile() && Object.hasOwn(fixture, file),
      'Unexpected candidate path');
  }
  checkedRead(workspace, 'LICENSE', fixture.LICENSE);
  checkedRead(workspace, stylesheet, fixture[stylesheet]);
  const candidate = join(workspace, relativePath);
  assert.ok(lstatSync(candidate).isFile(), 'Candidate source must be a regular file');
  const before = checkedRead(join(root, fixturePrefix), relativePath, originalSha).toString();
  const after = readFileSync(candidate, 'utf8');
  const [prefix, suffix, extra] = before.split(original);
  assert.ok(suffix && extra === undefined && after.startsWith(prefix) && after.endsWith(suffix));
  const expression = after.slice(prefix.length, after.length - suffix.length);
  assert.match(expression, /^tabIndex=\{selected[ \t]*\|\|[ \t]*\([ \t]*idx[ \t]*===[ \t]*0[ \t]*&&[ \t]*!options\.some\([ \t]*(option|opt|item|o|candidate)[ \t]*=>[ \t]*\1\.value[ \t]*===[ \t]*current[ \t]*\)[ \t]*\) \? 0 : -1\}$/,
    'Candidate must be confined to the approved Boolean guard');
  return after;
}

function checkHarness() {
  for (const [file, expected] of Object.entries(harness)) checkedRead(join(root, 'verification'), file, expected);
}

async function getPort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

export async function runBrowser(workspace, output) {
  checkHarness();
  mkdirSync(output, { mode: 0o700 });
  const report = join(output, 'report.json');
  const port = await getPort();
  const startedAt = new Date().toISOString();
  const harnessDir = join(root, 'verification');
  const play = spawn(process.execPath, [
    join(harnessDir, 'node_modules/@playwright/test/cli.js'), 'test', '--repeat-each=3',
  ], {
    cwd: harnessDir,
    env: {
      PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
      HOME: process.env.HOME, TMPDIR: output,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      TAB_SHIFT_CHROME: process.env.TAB_SHIFT_CHROME,
      TAB_SHIFT_FIXTURE: workspace, TAB_SHIFT_PORT: String(port),
      TAB_SHIFT_ARTIFACTS: join(output, 'traces'), TAB_SHIFT_REPORT: report,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 75_000,
  });
  let log = '';
  const record = (chunk) => { if (log.length <= 120_000) log += chunk; };
  play.stdout.on('data', record);
  play.stderr.on('data', record);
  const exitCode = await new Promise((resolve, reject) => {
    play.once('error', reject);
    play.once('close', resolve);
  });
  writeFileSync(join(output, 'run.log'), log, { mode: 0o600 });
  checkHarness();
  return { ...readBrowserReport(report, exitCode), startedAt, endedAt: new Date().toISOString(), harness };
}

export function publishableCandidate(dir, base, updated) {
  const target = join(fixturePrefix, relativePath);
  git(root, ['clone', '-q', '--no-local', '--no-checkout', root, dir]);
  git(dir, ['checkout', '-q', '--detach', base]);
  checkedRead(join(dir, fixturePrefix), relativePath, originalSha);
  writeFileSync(join(dir, target), updated);
  git(dir, ['add', '--', target]);
  const diff = git(dir, ['diff', '--cached', '--', target]) + '\n';
  git(dir, ['-c', 'user.name=Tab Shift', '-c', 'user.email=tab-shift@localhost',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '-qm', 'Keep the empty radio group in the keyboard tab order']);
  const candidateSha = git(dir, ['rev-parse', 'HEAD']);
  assert.equal(git(dir, ['diff', '--name-only', base, candidateSha]), target);
  return { candidateSha, diff, patchSha256: sha256(diff), postimageSha256: sha256(updated) };
}
