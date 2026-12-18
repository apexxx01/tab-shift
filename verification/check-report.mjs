import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const baselineRadioHash = 'cbacf51c60f47f5c4b32c68d5fe377e228c0be4a210ecdd587126de10795ee49';
const verifierHashes = new Map([
  ['tests/radio.spec.mjs', 'ba014186fcdad0eccd6856b3b83237231d57ca231474b1325fed9e917a455dcd'],
  ['fixture.jsx', 'bb43dc8f4678ed447364e971bce118fd4b0a87d84723b45df016f13466c8eed2'],
]);
const keyboardTitle = 'a keyboard user reaches, selects and submits an initially empty radio group';
const pointerTitle = 'the pointer path still selects and submits the same value';

async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

function collect(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(collect)];
}

function resultsFor(specs, title) {
  const spec = specs.find((entry) => entry.title === title);
  const results = spec?.tests?.flatMap((test) => test.results) ?? [];
  if (results.length !== 3) throw new Error(`Expected three results for ${title}`);
  return results;
}

function verifyKeyboard(result, baseline) {
  const focus = result.attachments.find((item) => item.name === 'focus-after-tab');
  if (!focus?.body) throw new Error('Keyboard run did not reach the focus test');
  const observation = JSON.parse(Buffer.from(focus.body, 'base64').toString('utf8'));
  if (baseline) {
    if (result.status !== 'failed' || observation.activeTag !== 'BUTTON' ||
        observation.activeText !== 'Submit' || JSON.stringify(observation.radioTabIndices) !== '[-1,-1]') {
      throw new Error('Historical fixture did not reproduce the expected skipped radio group');
    }
  } else if (result.status !== 'passed' || observation.activeRole !== 'radio' ||
             observation.activeText !== 'Email') {
    throw new Error('Candidate did not complete the keyboard journey');
  }
}

const [fixture, reportPath] = process.argv.slice(2);
if (!fixture || !reportPath) throw new Error('Provide the fixture directory and Playwright report path');
for (const [path, expected] of verifierHashes) {
  if (await digest(new URL(path, import.meta.url)) !== expected) {
    throw new Error(`Locked verifier changed: ${path}`);
  }
}
const radioPath = resolve(fixture, 'components/RadioGroup/RadioGroup.tsx');
const baseline = await digest(radioPath) === baselineRadioHash;
const report = JSON.parse(await readFile(reportPath, 'utf8'));
if (report.errors?.length) throw new Error('Playwright reported a runner error');
const specs = report.suites.flatMap(collect);
for (const result of resultsFor(specs, keyboardTitle)) verifyKeyboard(result, baseline);
if (resultsFor(specs, pointerTitle).some((result) => result.status !== 'passed')) {
  throw new Error('The pointer control failed');
}
console.log(baseline ? 'Historical keyboard failure reproduced. Pointer control passed.' :
  'Candidate passed the locked keyboard journey and pointer control.');
