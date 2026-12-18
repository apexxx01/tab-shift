import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function resultsIn(suite) {
  return [
    ...(suite.specs ?? []).flatMap((spec) =>
      spec.tests.flatMap((test) => test.results.map((result) => ({ title: spec.title, ...result })))),
    ...(suite.suites ?? []).flatMap(resultsIn),
  ];
}

function keyboardResult({ status, duration, attachments, errors }) {
  const focus = attachments.filter(({ name }) => name === 'focus-after-tab');
  if (focus.length !== 1 || focus[0].contentType !== 'application/json' || !focus[0].body) {
    throw new Error('Keyboard run is missing its focus receipt');
  }
  return {
    status,
    durationMs: duration,
    focus: JSON.parse(Buffer.from(focus[0].body, 'base64')),
    focusAssertionFailed: errors.length === 1 &&
      errors[0].message.includes('Tab from Contact name should reach the first radio'),
  };
}

export function readBrowserReport(file, exitCode) {
  const bytes = readFileSync(file);
  const report = JSON.parse(bytes);
  const results = report.suites.flatMap(resultsIn);
  const keyboard = results.filter(({ title }) => title.startsWith('a keyboard user')).map(keyboardResult);
  const pointer = results.filter(({ title }) => title.startsWith('the pointer path'))
    .map(({ status, duration }) => ({ status, durationMs: duration }));

  let outcome = 'invalid';
  if (results.length === 6 && keyboard.length === 3 && pointer.length === 3 &&
      !report.errors.length && pointer.every(({ status }) => status === 'passed')) {
    if (exitCode === 1 && keyboard.every(({ status, focus, focusAssertionFailed }) =>
      status === 'failed' && focusAssertionFailed &&
      focus.activeText === 'Submit' && focus.activeTag === 'BUTTON' && focus.activeRole === null &&
      JSON.stringify(focus.radioTabIndices) === '[-1,-1]')) {
      outcome = 'reproduced';
    }
    if (exitCode === 0 && keyboard.every(({ status, focus }) =>
      status === 'passed' && focus.activeText === 'Email' && focus.activeTag === 'DIV' &&
      focus.activeRole === 'radio' && JSON.stringify(focus.radioTabIndices) === '[0,-1]')) {
      outcome = 'passed';
    }
  }

  return {
    reportSha256: createHash('sha256').update(bytes).digest('hex'),
    outcome, keyboard, pointer, durationMs: report.stats.duration,
  };
}
