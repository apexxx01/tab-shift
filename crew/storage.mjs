import { randomUUID } from 'node:crypto';
import {
  appendFileSync, closeSync, fsyncSync, linkSync, openSync, readFileSync, renameSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeSynced(path, value) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function atomicJson(path, value) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeSynced(temp, value);
    renameSync(temp, path);
    const fd = openSync(dirname(path), 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } finally {
    unlinkIfPresent(temp);
  }
}

export function emit(dir, event) {
  appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({
    ...event, at: new Date().toISOString(), pid: process.pid,
  }) + '\n', { mode: 0o600 });
}

export function readEvents(dir) {
  return readFileSync(join(dir, 'events.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse);
}

function unlinkIfPresent(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function acquireRun(dir) {
  const lock = join(dir, '.worker.lock');
  const temp = lock + '.' + randomUUID();
  try {
    writeSynced(temp, { pid: process.pid });
    linkSync(temp, lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Run is locked by another worker');
  } finally {
    unlinkIfPresent(temp);
  }
  return () => unlinkIfPresent(lock);
}

// The drill alone can release its own definitively reaped worker's lock.
export function releaseKilledWorker(dir, pid) {
  const lock = join(dir, '.worker.lock');
  if (readJson(lock).pid !== pid) throw new Error('Killed worker did not own this run');
  unlinkSync(lock);
}
