import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

const completeLine = '\n';
const maxJournal = 1024 * 1024;
const version = 1;

export function newSchedule({ startedAtUtc, pullRequest, candidateSha, watchDuration, cadenceMs, smoke, rehearsal, initialRepair }) {
  return {
    kind: 'shift-started', scheduleVersion: version, pid: process.pid, startedAtUtc, pullRequest,
    candidateSha, watchDuration, cadenceMs, smoke, rehearsal, initialRepairReportSha256: initialRepair?.reportSha256 ?? null,
    postimageSha256: initialRepair?.postimageSha256 ?? null,
  };
}

export function writerAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw new Error('Could not confirm the previous watch process has exited');
  }
}

function checkHeader(actual, expected) {
  if (actual?.kind !== 'shift-started' || actual.scheduleVersion !== version ||
      !Number.isFinite(Date.parse(actual.startedAtUtc)) ||
      ['pullRequest', 'candidateSha', 'watchDuration', 'cadenceMs', 'smoke', 'rehearsal',
        'initialRepairReportSha256', 'postimageSha256'].some((key) => actual[key] !== expected[key]) ||
      !actual.initialRepairReportSha256 || !actual.postimageSha256) {
    throw new Error('Previous journal does not match the watch schedule and verified repair');
  }
}

async function journalBytes(source) {
  const handle = await open(join(source, 'events.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxJournal) throw new Error('Invalid previous watch journal');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function validateSlot(record, index, cadenceMs, durationMs) {
  if (record.index !== index || record.scheduledMs !== index * cadenceMs || record.scheduledMs > durationMs ||
      record.slotName !== observationName(index)) {
    throw new Error('Previous watch journal has a missing or repeated observation');
  }
}

function validateFinished(record, pending) {
  if (!pending || !Array.isArray(record.reasons) || !record.browser || !record.gate ||
      record.startedAtUtc !== pending.startedAtUtc || record.startedElapsedMs !== pending.startedElapsedMs ||
      !Number.isFinite(Date.parse(record.finishedAtUtc)) || record.finishedElapsedMs < record.startedElapsedMs) {
    throw new Error('Previous watch journal has an unmatched finished observation');
  }
}

export function observationName(index) {
  return `observation-${String(index + 1).padStart(2, '0')}`;
}

export function skippedSlot(index, scheduledMs, atUtc, reason, pending = null) {
  return {
    index, scheduledMs, slotName: observationName(index),
    startedAtUtc: pending?.startedAtUtc ?? null,
    startedElapsedMs: pending?.startedElapsedMs ?? null,
    finishedAtUtc: null, finishedElapsedMs: null, recordedAtUtc: atUtc,
    reasons: [reason], browser: { reason }, gate: { reason },
  };
}

function validateWriter(pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error('Previous watch journal has no valid worker identity');
}

export async function loadResume(source, expected, isWriterAlive) {
  const bytes = await journalBytes(source);
  const text = bytes.toString('utf8');
  // A kill can split the final append. Only a newline terminates a durable record.
  const prefix = text.slice(0, text.lastIndexOf(completeLine) + 1).trimEnd();
  if (!prefix) throw new Error('Previous watch journal has no complete entries');
  const events = prefix.split(completeLine).map(line => JSON.parse(line));
  const [header, ...tail] = events;
  checkHeader(header, expected);
  const latestWriter = tail.filter(({ kind }) => kind === 'shift-resumed').at(-1)?.pid ?? header.pid;
  validateWriter(latestWriter);
  if (isWriterAlive(latestWriter)) throw new Error('Previous watch process is still running');

  let pending = null;
  const observations = [];
  for (const { kind, ...record } of tail) {
    if (kind === 'shift-resumed') {
      if (pending) throw new Error('Previous resume did not close its interrupted slot');
      validateWriter(record.pid);
      continue;
    }
    if (kind === 'shift-finished') throw new Error('Previous watch is already closed');
    validateSlot(record, observations.length, header.cadenceMs, header.watchDuration);

    if (kind === 'observation-started') {
      if (pending || !Number.isFinite(Date.parse(record.startedAtUtc)) || !Number.isFinite(record.startedElapsedMs)) {
        throw new Error('Previous watch journal has an invalid observation start');
      }
      pending = record;
    } else if (kind === 'observation-finished') {
      validateFinished(record, pending);
      pending = null;
      observations.push(record);
    } else if (kind === 'observation-skipped') {
      const reason = pending ? 'observation-interrupted' : 'observation-missed';
      if (record.reasons?.length !== 1 || record.reasons[0] !== reason ||
          record.startedAtUtc !== (pending?.startedAtUtc ?? null) ||
          record.startedElapsedMs !== (pending?.startedElapsedMs ?? null) ||
          record.finishedAtUtc !== null || record.finishedElapsedMs !== null ||
          !Number.isFinite(Date.parse(record.recordedAtUtc)) || !record.browser || !record.gate) {
        throw new Error('Previous watch journal has an invalid skipped observation');
      }
      pending = null;
      observations.push(record);
    } else {
      throw new Error('Previous watch journal has an unknown entry');
    }
  }
  return {
    header, events, observations, pending,
    sourceJournalSha256: createHash('sha256').update(bytes).digest('hex'),
    ignoredTornTail: !text.endsWith(completeLine),
  };
}

export async function claimContinuation(source, output) {
  try {
    await writeFile(join(source, '.watch-continuation'), basename(output) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Previous watch already has a continuation');
    throw error;
  }
}
