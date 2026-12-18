import { readFileSync } from 'node:fs';
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactPath } from '../crew/artifact-paths.mjs';
import { pathToFileURL } from 'node:url';
import { renderJourneys } from './journeys.mjs';

const styles = readFileSync(new URL('./morning.css', import.meta.url), 'utf8');
const shaPattern = /^[0-9a-f]{40}$/;
const repository = 'apexxx01/tab-shift';
const decisions = { ready: 'Ready for review', held: 'Held', healthy: 'Healthy' };
const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium',
});
const htmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function escape(value) {
  return text(value).replace(/[&<>"']/g, (character) => htmlCharacters[character]);
}

function safeHref(value) {
  if (typeof value !== 'string' || !value || /[\s\u0000-\u001f\u007f\\]/.test(value)) return '';
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && !url.username && !url.password) return url.href;
    } catch {
      return '';
    }
    return '';
  }
  const parts = value.replace(/^\.\//, '').split('/');
  if (parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..')) {
    return './' + parts.join('/');
  }
  return '';
}

function link(label, value) {
  const href = safeHref(value);
  return href ? `<a href="${escape(href)}">${escape(label)}</a>` : '';
}

function passingCloud(item) {
  const { candidate, cloud } = item;
  const sha = text(candidate?.sha);
  return shaPattern.test(sha) && cloud?.repository === repository &&
    cloud.projectKey === 'apexxx01_tab-shift' && Number.isSafeInteger(cloud.pullRequest) &&
    cloud.pullRequest > 0 && !cloud.detail && cloud.candidateSha === sha &&
    cloud.checkHeadSha === sha && cloud.qualityGateStatus === 'OK' &&
    cloud.checkConclusion === 'success' &&
    /^https:\/\/github\.com\/apexxx01\/tab-shift\/runs\/[1-9][0-9]*$/.test(safeHref(cloud.checkUrl));
}

function evidenceGap(item) {
  if (item.verifier !== 'passed' || item.after?.status !== 'passed' ||
      !text(item.before?.focus) || !text(item.after?.focus) ||
      !safeHref(item.before?.trace) || !safeHref(item.after?.trace)) {
    return ['The unchanged browser verification is incomplete.', 'Run the locked verifier and attach both browser traces.'];
  }
  if (item.pointer?.before !== 'passed' || item.pointer?.after !== 'passed') {
    return ['The pointer control has not passed on both runs.', 'Inspect the pointer traces and rerun the locked verifier.'];
  }
  if (item.eventCheck?.status !== 'passed' || !safeHref(item.eventCheck?.href)) {
    return ['The required event check has not passed.', 'Run the event check and attach its receipt.'];
  }
  if (item.decision === 'healthy') return null;
  if (!text(item.tirion?.provider) || !safeHref(item.tirion?.href) || !safeHref(item.candidate?.diff)) {
    return ['The repair receipt or scoped diff is missing.', 'Attach the Tirion receipt and the candidate diff.'];
  }
  if (!passingCloud(item)) {
    return ['The exact candidate lacks a passing SonarQube Cloud check.', 'Verify the current PR head and attach its passing gate result.'];
  }
  return null;
}

function qualify(item) {
  const gap = evidenceGap(item);
  if (gap || !['ready', 'healthy'].includes(item.decision)) {
    const [reason, nextAction] = gap ?? ['The run did not record a review decision.', 'Inspect the linked run evidence.'];
    return {
      ...item, decision: 'held',
      reason: text(item.decision === 'held' ? item.reason : '', reason),
      nextAction: text(item.decision === 'held' ? item.nextAction : '', nextAction),
    };
  }
  return { ...item };
}

function formatTime(timestamp) {
  if (typeof timestamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) return '';
  const time = new Date(timestamp);
  return Number.isNaN(time.getTime())
    ? ''
    : `<time datetime="${time.toISOString()}">${escape(ist.format(time))}</time>`;
}

function shiftWindow(shift) {
  const started = formatTime(shift?.startedAt);
  const finished = formatTime(shift?.finishedAt);
  if (started && finished && Date.parse(shift.finishedAt) >= Date.parse(shift.startedAt)) {
    return `${started} to ${finished} IST`;
  }
  return started ? `Started ${started} IST · End unrecorded` : 'Shift window unrecorded';
}

function receipt(label, value, hrefLabel) {
  return value ? `<div><dt>${label}</dt>
    <dd><code>${escape(value.id) || 'Run ID unrecorded'}</code></dd>
    <dd>${link(hrefLabel, value.log) || 'Log unrecorded'}</dd>
  </div>` : `<div><dt>${label}</dt><dd>No receipt recorded</dd></div>`;
}

function drillSummary(drill) {
  if (!drill) return '';
  const observed = [];
  if (drill.savedProbe === true) observed.push('Probe saved');
  if (drill.resumedReviewer === true) observed.push('Reviewer resumed');
  for (const [label, count] of [['Probe executions', drill.probeExecutions], ['Reviewer executions', drill.reviewExecutions]]) {
    if (Number.isSafeInteger(count) && count >= 0) observed.push(`${label} ${count}`);
  }
  return observed.length ? `<p>${escape(observed.join(' · '))}</p>` : '';
}

function renderCase(item) {
  const { cloud, candidate, eventCheck, tirion } = item;
  const displaySha = shaPattern.test(text(candidate?.sha)) ? `<code>${escape(candidate.sha)}</code>` : 'Unrecorded';
  const cloudStatus = cloud
    ? `Gate ${escape(cloud.qualityGateStatus) || 'unrecorded'} · Check ${escape(cloud.checkConclusion) || 'unrecorded'}`
    : 'Unrecorded';
  const checkedSha = shaPattern.test(text(cloud?.checkHeadSha))
    ? `<br>Check head <code>${escape(cloud.checkHeadSha)}</code>`
    : '';
  const evidenceLink = (label, href) => {
    const anchor = link(label, href);
    return anchor ? ` · ${anchor}` : '';
  };
  return `<article>
    <div class="case-header">
      <h3>${escape(item.name) || 'Unnamed case'}</h3>
      <p class="decision ${item.decision}">${decisions[item.decision]}</p>
    </div>
    ${item.decision === 'held' ? `<p class="next">${escape(item.reason)}</p>
      <p><strong>Next action</strong> · ${escape(item.nextAction)}</p>` : ''}
    ${renderJourneys(item, escape, link)}
    <dl class="proof">
      <dt>Verifier</dt><dd>${escape(item.verifier) || 'Unrecorded'}</dd>
      <dt>Candidate</dt><dd>${displaySha}${evidenceLink('Scoped diff', candidate?.diff)}</dd>
      <dt>Tirion</dt><dd>${escape(tirion?.provider) || 'Unrecorded'}${evidenceLink('Tirion receipt', tirion?.href)}</dd>
      <dt>SonarQube Cloud</dt><dd>${cloudStatus}${evidenceLink('Candidate check', cloud?.checkUrl)}${checkedSha}</dd>
      <dt>Event check</dt><dd>${escape(eventCheck?.status) || 'Unrecorded'}${evidenceLink('Event check receipt', eventCheck?.href)}</dd>
    </dl>
  </article>`;
}

export function renderMorningReport({ shift, drill, mainGate, cases }) {
  if (!Array.isArray(cases) || !cases.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
    throw new TypeError('Morning report requires a cases array');
  }
  const rows = cases.map(qualify);
  const counts = { ready: 0, held: 0, healthy: 0 };
  for (const row of rows) counts[row.decision] += 1;
  const mainSha = shaPattern.test(text(mainGate?.sha)) ? ` · <code>${escape(mainGate.sha)}</code>` : '';
  const mainLink = link('Main gate receipt', mainGate?.href);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Tab Shift · Morning report</title>
  <style>${styles}</style>
</head>
<body>
<main>
  <header>
    <p class="brand">Tab Shift</p>
    <h1>Morning report</h1>
    <p class="shift-window">${shiftWindow(shift)}</p>
  </header>
  <dl class="counts">
    ${Object.entries(decisions).map(([key, label]) => `<div><dt>${label}</dt><dd>${counts[key]}</dd></div>`).join('')}
  </dl>
  <section aria-labelledby="review">
    <h2 id="review">Review decisions</h2>
    ${rows.length ? rows.map(renderCase).join('') : '<p>No cases recorded.</p>'}
  </section>
  <section aria-labelledby="runs">
    <h2 id="runs">Run receipts</h2>
    <dl class="receipts">
      ${receipt('Unattended shift', shift, 'Shift log')}
      ${receipt('Restart drill', drill, 'Drill log')}
      <div><dt>Main branch gate</dt><dd>${escape(mainGate?.status) || 'Unrecorded'}${mainSha}</dd>
        ${mainLink ? `<dd>${mainLink}</dd>` : ''}
      </div>
    </dl>
    ${drillSummary(drill)}
  </section>
</main>
</body>
</html>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2 || !process.env.TAB_SHIFT_REPORT_DIR) {
    console.error('Set TAB_SHIFT_REPORT_DIR and run node report/render.mjs');
    process.exitCode = 1;
  } else {
    try {
      const runDir = artifactPath(process.env.TAB_SHIFT_REPORT_DIR);
      const inputPath = join(runDir, 'morning-report.json');
      if (!(await lstat(inputPath)).isFile()) throw new Error('Expected a regular report input');
      const input = await readFile(inputPath, 'utf8');
      const html = renderMorningReport(JSON.parse(input));
      const scratch = await mkdtemp(join(runDir, '.morning-report-'));
      try {
        const temporary = join(scratch, 'report.html');
        await writeFile(temporary, html);
        await rename(temporary, join(runDir, 'morning-report.html'));
      } finally {
        await rm(scratch, { recursive: true });
      }
    } catch {
      console.error('Could not render the morning report from the configured artifact directory');
      process.exitCode = 1;
    }
  }
}
