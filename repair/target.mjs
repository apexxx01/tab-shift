import { constants } from 'node:fs';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

const component = 'components/RadioGroup/RadioGroup.tsx';
const allowedPaths = new Set([component, `fixtures/apg-react/${component}`]);
const expectedSha256 = 'cbacf51c60f47f5c4b32c68d5fe377e228c0be4a210ecdd587126de10795ee49';
const editable = 'tabIndex={selected ? 0 : -1}';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Permit the Boolean guard, and preserve the exact model text on insertion.
const guard = /^selected\s*\|\|\s*\(\s*idx\s*===\s*0\s*&&\s*!options\.some\(\s*(?<item>[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>\s*\k<item>\.value\s*===\s*current\s*\)\s*\)$/;
const safeParameter = new Set(['option', 'opt', 'item', 'o', 'candidate']);

export class RepairHold extends Error {}

async function inspectPath(root, relativePath) {
  let filename = root;
  const segments = relativePath.split('/');
  for (const [index, segment] of segments.entries()) {
    filename = join(filename, segment);
    const entry = await lstat(filename);
    const isTarget = index === segments.length - 1;
    if (entry.isSymbolicLink() || !(isTarget ? entry.isFile() : entry.isDirectory())) {
      throw new RepairHold('unsafe-target-path');
    }
  }
  return filename;
}

export async function readTarget(workspace, relativePath) {
  if (typeof workspace !== 'string' || workspace.length === 0 || !allowedPaths.has(relativePath)) {
    throw new RepairHold('unsafe-target-path');
  }
  const workspacePath = resolve(workspace);
  if (!(await lstat(workspacePath)).isDirectory()) throw new RepairHold('unsafe-target-path');
  const root = await realpath(workspacePath);
  const filename = await inspectPath(root, relativePath);
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) {
      throw new RepairHold('unsafe-target-file');
    }
    const bytes = await handle.readFile();
    const source = bytes.toString('utf8');
    const preimageSha256 = sha256(bytes);
    if (preimageSha256 !== expectedSha256) throw new RepairHold('source-hash-mismatch');
    if (source.split(editable).length !== 2) throw new RepairHold('ambiguous-edit');
    return { workspace, relativePath, filename, stat, source, preimageSha256 };
  } finally {
    await handle.close();
  }
}

export function prepareGuard(target, condition) {
  if (typeof condition !== 'string' || condition.length > 200 || /[\r\n\u2028\u2029]/.test(condition)) {
    throw new RepairHold('invalid-guard');
  }
  if (condition === 'selected') throw new RepairHold('unchanged-guard');
  if (!safeParameter.has(guard.exec(condition)?.groups.item)) throw new RepairHold('invalid-guard');

  const replacement = `tabIndex={${condition} ? 0 : -1}`;
  const bytes = Buffer.from(target.source.replace(editable, () => replacement));
  const postimageSha256 = sha256(bytes);
  if (target.preimageSha256 === postimageSha256) throw new RepairHold('unchanged-guard');
  return { bytes, postimageSha256 };
}

export async function applyGuard(target, bytes) {
  const directory = dirname(target.filename);
  const lockPath = join(directory, '.tab-shift-repair.lock');
  const temporary = join(directory, `.tab-shift-${randomUUID()}`);
  const lock = await open(lockPath, 'wx', 0o600).catch((error) => {
    if (error.code === 'EEXIST') throw new RepairHold('repair-in-progress');
    throw error;
  });
  try {
    const handle = await open(temporary, 'wx', target.stat.mode & 0o777);
    try {
      await handle.writeFile(bytes);
      await handle.chmod(target.stat.mode & 0o777);
      await handle.sync();
    } finally {
      await handle.close();
    }

    const current = await readTarget(target.workspace, target.relativePath);
    if (current.filename !== target.filename || current.stat.ino !== target.stat.ino ||
        current.stat.dev !== target.stat.dev || current.preimageSha256 !== target.preimageSha256) {
      throw new RepairHold('source-changed');
    }
    await rename(temporary, target.filename);
  } finally {
    await Promise.allSettled([rm(temporary, { force: true }), lock.close()]);
    await rm(lockPath, { force: true }).catch(() => {});
  }
}
