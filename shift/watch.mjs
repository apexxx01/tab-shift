import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { claimContinuation, loadResume, newSchedule, observationName, skippedSlot, writerAlive } from './watch-state.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const runFile = promisify(execFile);
const cadenceMs = 15 * 60 * 1000;
const durationMs = 25 * cadenceMs;
const timingToleranceMs = 60 * 1000;
const minimumQualifyingMs = 6 * 60 * 60 * 1000;
const clockDefaults = {
  utcNow: Date.now,
  monotonicNow: () => performance.now(),
  sleep: (ms, signal) => delay(Math.ceil(ms), undefined, { signal }),
};

const gitSha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const workflowId = /^workflow_run_[a-f0-9-]{36}$/;
const utc = (value) => new Date(value).toISOString();
const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function runSchedule({ durationMs, cadenceMs, signal, elapsedMs, sleep, observe, firstIndex = 0 }) {
  for (let index = firstIndex; index <= durationMs / cadenceMs; index++) {
    signal.throwIfAborted();
    const target = index * cadenceMs;
    const remaining = target - elapsedMs();
    if (remaining > 0) await sleep(remaining, signal);
    signal.throwIfAborted();
    await observe({ index, scheduledMs: target });
  }
}

async function executeNode(script, args, { timeout, signal, env }) {
  try {
    const { stdout } = await runFile(process.execPath, [script, ...args], {
      cwd: repositoryRoot,
      env: { ...process.env, ...env },
      timeout,
      signal,
      maxBuffer: 512 * 1024,
      killSignal: 'SIGKILL',
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, stdout: error.stdout ?? '' };
  }
}

export async function trustedWatchPaths(env, resume = false) {
  const root = env.TAB_SHIFT_ARTIFACT_ROOT;
  const live = env.TAB_SHIFT_WATCH_LIVE_DIR;
  const output = env.TAB_SHIFT_WATCH_OUTPUT_DIR;
  const previous = env.TAB_SHIFT_WATCH_RESUME_DIR;
  if (![root, live, output, ...(resume ? [previous] : [])].every((path) => typeof path === 'string' && isAbsolute(path))) {
    throw new Error('Set absolute TAB_SHIFT_ARTIFACT_ROOT, TAB_SHIFT_WATCH_LIVE_DIR and TAB_SHIFT_WATCH_OUTPUT_DIR and, when resuming, TAB_SHIFT_WATCH_RESUME_DIR');
  }
  const configuredRoot = resolve(root);
  if (!(await lstat(configuredRoot)).isDirectory()) throw new Error('Artifact root must be a directory');
  const canonicalRoot = await realpath(configuredRoot);

  async function check(path, mustExist) {
    const parts = relative(configuredRoot, resolve(path)).split(sep);
    if (!parts[0] || parts[0] === '..' || isAbsolute(parts.join(sep))) {
      throw new Error('Watch paths must be inside the artifact root');
    }
    let current = canonicalRoot;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      if (!mustExist && index === parts.length - 1) break;
      if (!(await lstat(current)).isDirectory()) throw new Error('Watch parent must be a real directory');
    }
    if (!mustExist) {
      const entry = await lstat(current).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (entry) throw new Error('Watch output directory already exists');
    }
    return current;
  }

  const completedDir = await check(live, true);
  const shiftDir = await check(output, false);
  if (!resume) return { completedDir, shiftDir };
  const resumeFrom = await check(previous, true);
  if (resumeFrom === completedDir || dirname(resumeFrom) !== dirname(shiftDir)) {
    throw new Error('The continuation needs a separate directory beside the previous watch');
  }
  return { completedDir, shiftDir, resumeFrom };
}

async function readJson(filename) {
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid receipt file');
    const bytes = await handle.readFile();
    return { data: JSON.parse(bytes), sha256: digestOf(bytes) };
  } finally {
    await handle.close();
  }
}

function browserPass(browser, outcome) {
  const keyboard = outcome === 'reproduced' ? 'failed' : 'passed';
  return browser?.outcome === outcome && digest.test(browser.reportSha256) &&
    Array.isArray(browser.keyboard) && browser.keyboard.length === 3 &&
    browser.keyboard.every((test) => test?.status === keyboard) &&
    Array.isArray(browser.pointer) && browser.pointer.length === 3 &&
    browser.pointer.every((test) => test?.status === 'passed');
}

function liveRunMatches(report, candidateSha) {
  return report?.mode === 'live' && report.case === 'radio' &&
    report.repair?.status === 'patched' && report.repair.provider === 'ollama' &&
    /^tirion\/repair-[a-f0-9-]{36}\.json$/.test(report.repair.receipt) &&
    report.verifier?.status === 'verified' && report.verifier.candidateSha === candidateSha &&
    digest.test(report.verifier.postimageSha256) &&
    report.repair.postimageSha256 === report.verifier.postimageSha256 &&
    browserPass(report.probe, 'reproduced') && browserPass(report.verifier.after, 'passed');
}

async function observeBrowser(execute, completedDir, observationDir, candidateSha, postimageSha256, signal) {
  const response = await execute('crew/observe.mjs', [completedDir, observationDir], {
    timeout: 8 * 60 * 1000, signal,
    env: {
      TAB_SHIFT_CREW_RUN_DIR: completedDir,
      TAB_SHIFT_CREW_OBSERVATION_DIR: observationDir,
    },
  });
  if (!response.ok) return { reason: 'browser-command-failed' };
  try {
    const receipt = await readJson(join(observationDir, 'observation.json'));
    const result = receipt.data;
    const evidence = {
      receipt: relative(join(observationDir, '..'), join(observationDir, 'observation.json')),
      receiptSha256: receipt.sha256,
      workflowRunId: workflowId.test(result.workflowRunId) ? result.workflowRunId : null,
      baselineReportSha256: digest.test(result.baseline?.reportSha256) ? result.baseline.reportSha256 : null,
      candidateReportSha256: digest.test(result.candidate?.reportSha256) ? result.candidate.reportSha256 : null,
    };
    if (result.candidateSha !== candidateSha || result.postimageSha256 !== postimageSha256) {
      return { ...evidence, reason: 'observation-candidate-mismatch' };
    }
    const summaries = [result.agents?.probe, result.agents?.verifier];
    if (!evidence.workflowRunId || result.status !== 'stable' || result.mode !== 'live' || result.omegaVersion !== '1.5.0' ||
        !browserPass(result.baseline, 'reproduced') || !browserPass(result.candidate, 'passed') ||
        !summaries.every((summary) => typeof summary === 'string' && summary.trim())) {
      return { ...evidence, reason: 'browser-retest-held' };
    }
    return { ...evidence, reason: null };
  } catch {
    return { reason: 'observation-receipt-unavailable' };
  }
}

async function observeGate(execute, prNumber, candidateSha, signal) {
  const response = await execute('cloud/check-gate.mjs', [String(prNumber), candidateSha], {
    timeout: 75 * 1000, signal,
  });
  try {
    const result = JSON.parse(response.stdout);
    const checkUrl = typeof result.checkUrl === 'string' &&
      /^https:\/\/github\.com\/apexxx01\/tab-shift\/[^\s<>()]+$/.test(result.checkUrl)
      ? result.checkUrl : null;
    const evidence = {
      checkHeadSha: gitSha.test(result.checkHeadSha) ? result.checkHeadSha : null,
      qualityGateStatus: result.qualityGateStatus === 'OK' ? 'OK' : null,
      checkConclusion: result.checkConclusion === 'success' ? 'success' : null,
      checkUrl,
    };
    if (result.pullRequest !== prNumber || result.candidateSha !== candidateSha ||
        (evidence.checkHeadSha && evidence.checkHeadSha !== candidateSha)) return { ...evidence, reason: 'cloud-candidate-mismatch' };
    const passed = response.ok && !result.detail && checkUrl &&
      evidence.checkHeadSha === candidateSha && evidence.qualityGateStatus === 'OK' && evidence.checkConclusion === 'success' &&
      result.repository === 'apexxx01/tab-shift' && result.projectKey === 'apexxx01_tab-shift';
    return { ...evidence, reason: passed ? null : 'cloud-gate-held' };
  } catch {
    return { reason: 'cloud-receipt-unavailable' };
  }
}

function markdown(report) {
  const last = report.observations.at(-1);
  const prior = report.initialRepair;
  const decision = report.decision === 'ready-for-review' ? 'Ready for review' : 'Held';
  const heldSlots = report.observations.filter(({ reasons }) => reasons.length);
  return `# Tab Shift morning report

**${decision}** · PR #${report.pullRequest} · \`${report.candidateSha}\`

- Watch window in UTC · ${report.firstObservationUtc ?? 'No observation'} to ${report.lastObservationUtc ?? 'No observation'}
- Wall-clock coverage · ${(report.coverage.wallMs / 3_600_000).toFixed(2)} hours
- Monotonic coverage · ${report.coverage.monotonicMs === null ? 'Unavailable across a process restart' : (report.coverage.monotonicMs / 3_600_000).toFixed(2) + ' hours'}
- Watch status · ${report.status}${report.qualifyingWindow ? ' with a qualifying window' : ' with a non-qualifying window'}
- Continuation · ${report.resumed ? 'Resumed from an interrupted watch. A fresh unattended run is required to qualify.' : 'New watch'}
- Initial live repairs · ${report.counts.repairs}
- Repeat observations · ${report.counts.stable} stable, ${report.counts.held} held, ${report.counts.expected} planned
- Keyboard · ${prior ? 'Tab skipped the choices at baseline and reached Email after repair' : 'No verified initial repair'}
- Pointer · ${prior ? 'Three passing baseline controls and three passing retests after repair' : 'No verified initial repair'}
- Latest exact-commit gate · ${last?.gate.reason === null ? 'Passed' : 'Held or unavailable'}${last?.gate.checkUrl ? ` · [SonarCloud check](${last.gate.checkUrl})` : ''}
- Decision reason · ${report.reasons.length ? report.reasons.join(', ') : 'All browser and gate checks passed'}

${heldSlots.length ? '## Held observations\n\n' + heldSlots.map((slot) =>
    `- Observation ${slot.index + 1} at ${slot.startedAtUtc ?? slot.recordedAtUtc} · ${slot.reasons.join(', ')}`).join('\n') + '\n\n' : ''}[Machine report](morning-report.json) · [Watch events](events.jsonl)
`;
}

async function repairEvidence(completedDir, candidateSha) {
  try {
    const initial = await readJson(join(completedDir, 'report.json'));
    if (!liveRunMatches(initial.data, candidateSha)) return { reason: 'initial-live-candidate-mismatch' };
    const { repair, verifier } = initial.data;
    return { initialRepair: {
      reportSha256: initial.sha256, provider: repair.provider,
      tirionReceipt: repair.receipt, postimageSha256: verifier.postimageSha256,
    } };
  } catch {
    return { reason: 'initial-live-report-unavailable' };
  }
}

async function startJournal(shiftDir, source, resumed, header, atUtc) {
  await mkdir(shiftDir, { mode: 0o700 });
  const path = join(shiftDir, 'events.jsonl');
  const journal = await open(path, 'wx', 0o600);
  try {
    const events = resumed ? [...resumed.events] : [header];
    if (resumed) {
      for (const slot of resumed.observations) {
        if (slot.browser.receipt && !slot.browser.receiptOrigin) slot.browser.receiptOrigin = basename(source);
      }
    }
    if (resumed?.pending) {
      const { index, scheduledMs } = resumed.pending;
      const slot = skippedSlot(index, scheduledMs, atUtc, 'observation-interrupted', resumed.pending);
      resumed.observations.push(slot);
      events.push({ kind: 'observation-skipped', ...slot });
    }
    if (resumed) {
      events.push({
        kind: 'shift-resumed', pid: process.pid, atUtc, sourceJournalSha256: resumed.sourceJournalSha256, ignoredTornTail: resumed.ignoredTornTail,
        retainedObservations: resumed.observations.length,
      });
    }
    await journal.appendFile(events.map(event => JSON.stringify(event) + '\n').join(''));
    await journal.sync();
    if (resumed) await claimContinuation(source, shiftDir);
    return journal;
  } catch (error) {
    await journal.close();
    await unlink(path);
    await rmdir(shiftDir);
    throw error;
  }
}

function reportCoverage(observations, resumed) {
  const executed = observations.filter((slot) => slot.finishedAtUtc);
  const first = executed.at(0);
  const last = executed.at(-1);
  return {
    firstObservationUtc: first?.startedAtUtc ?? null,
    lastObservationUtc: last?.startedAtUtc ?? null,
    coverage: {
      wallMs: first ? Date.parse(last.startedAtUtc) - Date.parse(first.startedAtUtc) : 0,
      monotonicMs: resumed ? null : first ? last.startedElapsedMs - first.startedElapsedMs : 0,
    },
  };
}

export async function runWatch({
  completedDir, shiftDir, pullRequest, candidateSha, smoke = false, rehearsal = false, resumeFrom = null,
}, {
  clock = clockDefaults, execute = executeNode, signal = new AbortController().signal, isWriterAlive = writerAlive,
} = {}) {
  if (!Number.isSafeInteger(pullRequest) || pullRequest < 1 || typeof candidateSha !== 'string' ||
      !gitSha.test(candidateSha) || (smoke && rehearsal) ||
      typeof completedDir !== 'string' || !completedDir || typeof shiftDir !== 'string' || !shiftDir) {
    throw new Error('Expected run and shift directories, a positive PR number, and a full lowercase Git SHA');
  }
  completedDir = resolve(completedDir);
  shiftDir = resolve(shiftDir);
  const slotCadenceMs = rehearsal ? 60_000 : cadenceMs;
  const watchDuration = smoke ? 0 : rehearsal ? 2 * slotCadenceMs : durationMs;
  const slotToleranceMs = rehearsal ? 5000 : timingToleranceMs;
  const expected = watchDuration / slotCadenceMs + 1;
  const { initialRepair = null, reason: repairReason } = await repairEvidence(completedDir, candidateSha);
  const epochWall = clock.utcNow();
  const epochMonotonic = clock.monotonicNow();
  const startedAtUtc = utc(epochWall);
  const header = newSchedule({
    startedAtUtc, pullRequest, candidateSha, watchDuration, cadenceMs: slotCadenceMs, smoke, rehearsal, initialRepair,
  });
  const resumed = resumeFrom ? await loadResume(resumeFrom, header, isWriterAlive) : null;
  if (resumed) {
    const last = resumed.observations.at(-1);
    const lastTime = Date.parse(resumed.pending?.startedAtUtc ?? last?.finishedAtUtc ?? last?.recordedAtUtc ?? resumed.header.startedAtUtc);
    if (lastTime > epochWall + slotToleranceMs) throw new Error('Current clock precedes the previous watch journal');
  }
  const journal = await startJournal(shiftDir, resumeFrom, resumed, header, startedAtUtc);
  const log = async (event) => {
    await journal.appendFile(JSON.stringify(event) + '\n');
    await journal.sync();
  };
  const observations = resumed?.observations ?? [];
  const seenWorkflows = new Set(observations.map(slot => slot.browser.workflowRunId).filter(Boolean));
  const scheduleEpoch = Date.parse(resumed?.header.startedAtUtc ?? startedAtUtc);
  const elapsedMs = () => epochWall - scheduleEpoch + clock.monotonicNow() - epochMonotonic;
  let status = 'completed';
  let terminalReason = repairReason ?? null;

  try {
    try {
      if (terminalReason) throw new Error(terminalReason);
      await runSchedule({
        durationMs: watchDuration, cadenceMs: slotCadenceMs, signal, elapsedMs, sleep: clock.sleep, firstIndex: observations.length,
        observe: async ({ index, scheduledMs }) => {
          const started = clock.utcNow();
          const startedElapsedMs = elapsedMs();
          const startedAtUtc = utc(started);
          const slotName = observationName(index);
          if (resumed && Math.max(started - scheduleEpoch, startedElapsedMs) > scheduledMs + slotToleranceMs) {
            const slot = skippedSlot(index, scheduledMs, startedAtUtc, 'observation-missed');
            await log({ kind: 'observation-skipped', ...slot });
            observations.push(slot);
            return;
          }
          const reasons = [];
          if (Math.abs(started - scheduleEpoch - scheduledMs) > slotToleranceMs ||
              Math.abs(startedElapsedMs - scheduledMs) > slotToleranceMs) {
            reasons.push('schedule-drift');
          }
          await log({ kind: 'observation-started', index, scheduledMs, startedAtUtc, startedElapsedMs, slotName });
          const browser = await observeBrowser(
            execute, completedDir, join(shiftDir, slotName), candidateSha, initialRepair.postimageSha256, signal,
          );
          const gate = signal.aborted
            ? { reason: 'interrupted' }
            : await observeGate(execute, pullRequest, candidateSha, signal);
          if (browser.reason) reasons.push(browser.reason);
          if (browser.workflowRunId) {
            if (seenWorkflows.has(browser.workflowRunId)) reasons.push('observation-replayed');
            seenWorkflows.add(browser.workflowRunId);
          }
          if (gate.reason && gate.reason !== 'interrupted') reasons.push(gate.reason);
          if (signal.aborted) reasons.push('interrupted');
          const slot = {
            index, slotName, scheduledMs, startedAtUtc, startedElapsedMs,
            finishedAtUtc: utc(clock.utcNow()), finishedElapsedMs: elapsedMs(),
            reasons, browser, gate,
          };
          await log({ kind: 'observation-finished', ...slot });
          observations.push(slot);
          signal.throwIfAborted();
        },
      });
    } catch {
      status = signal.aborted ? 'interrupted' : 'failed';
      terminalReason ??= signal.aborted ? 'interrupted' : 'watch-failed';
    }

    const covered = reportCoverage(observations, resumed);
    const qualifyingWindow = !smoke && !rehearsal && !resumed && status === 'completed' && observations.length === expected &&
      covered.coverage.wallMs >= minimumQualifyingMs && covered.coverage.monotonicMs >= minimumQualifyingMs &&
      !observations.some((slot) => slot.reasons.includes('schedule-drift'));
    const held = observations.filter((slot) => slot.reasons.length).length;
    const reasons = [...new Set([
      terminalReason, smoke && 'smoke-window', rehearsal && 'rehearsal-window', resumed && 'watch-resumed',
      !smoke && !rehearsal && !qualifyingWindow && !resumed && 'incomplete-window',
      ...observations.flatMap((slot) => slot.reasons),
    ].filter(Boolean))];
    const report = {
      schemaVersion: 1, pullRequest, candidateSha, status, smoke, rehearsal, resumed: Boolean(resumed), qualifyingWindow,
      decision: qualifyingWindow && held === 0 ? 'ready-for-review' : 'held',
      startedAtUtc: utc(scheduleEpoch), finishedAtUtc: utc(clock.utcNow()), ...covered,
      cadenceMs: slotCadenceMs, plannedDurationMs: watchDuration, reasons, initialRepair,
      counts: { repairs: initialRepair ? 1 : 0, stable: observations.length - held, held, expected },
      observations,
    };
    await writeFile(join(shiftDir, 'morning-report.md'), markdown(report), { flag: 'wx', mode: 0o600, flush: true });
    await writeFile(join(shiftDir, 'morning-report.json'), JSON.stringify(report, null, 2) + '\n', {
      flag: 'wx', mode: 0o600, flush: true,
    });
    await log({ kind: 'shift-finished', finishedAtUtc: report.finishedAtUtc, status, decision: report.decision });
    return report;
  } finally {
    await journal.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { smoke: { type: 'boolean' }, rehearsal: { type: 'boolean' }, resume: { type: 'boolean' } },
  });
  const [completedDir, shiftDir, prText, candidateSha, ...extra] = positionals;
  const { smoke = false, rehearsal = false, resume = false } = values;
  if (extra.length || (smoke && rehearsal) || !/^[1-9]\d*$/.test(prText ?? '')) {
    console.error('Usage: node shift/watch.mjs <completed-live-run-dir> <new-shift-dir> <PR-number> <candidate-SHA> [--smoke | --rehearsal] [--resume]');
    process.exitCode = 1;
  } else {
    const controller = new AbortController();
    const interrupt = () => controller.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const trusted = await trustedWatchPaths(process.env, resume);
      if (!completedDir || !shiftDir || resolve(completedDir) !== resolve(process.env.TAB_SHIFT_WATCH_LIVE_DIR) ||
          resolve(shiftDir) !== resolve(process.env.TAB_SHIFT_WATCH_OUTPUT_DIR)) {
        throw new Error('Positional watch directories must match the configured artifact directories');
      }
      const report = await runWatch({ ...trusted, pullRequest: Number(prText), candidateSha, smoke, rehearsal }, {
        signal: controller.signal,
      });
      console.log(JSON.stringify({ status: report.status, decision: report.decision, reasons: report.reasons, shiftDir }));
      process.exitCode = report.status === 'interrupted' ? 130
        : report.decision === 'ready-for-review' || ((report.smoke || report.rehearsal) && report.status === 'completed' && report.counts.held === 0)
          ? 0 : 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    }
  }
}
