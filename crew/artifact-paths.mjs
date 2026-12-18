import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const defaultRoot = new URL('../.tab-shift', import.meta.url);

export function artifactPath(input, { kind = 'directory', create = false } = {}) {
  if (!input || input.includes('\\') || input.split(sep).includes('..')) {
    throw new Error('Set the host artifact path inside TAB_SHIFT_ARTIFACT_ROOT');
  }
  const configuredRoot = process.env.TAB_SHIFT_ARTIFACT_ROOT
    ? resolve(process.env.TAB_SHIFT_ARTIFACT_ROOT) : defaultRoot;
  mkdirSync(configuredRoot, { mode: 0o700, recursive: true });
  const root = realpathSync(configuredRoot);
  const suppliedRoot = typeof configuredRoot === 'string' ? configuredRoot : root;
  const requested = resolve(suppliedRoot, input);
  const local = relative(suppliedRoot, requested);
  const parts = local.split(sep);
  if (isAbsolute(local) || parts.some((part) => !/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part))) {
    throw new Error('Artifact paths must be descendants of TAB_SHIFT_ARTIFACT_ROOT');
  }

  let path = root;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const leaf = index === parts.length - 1;
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry && leaf && create && kind === 'directory') continue;
    const expectedFile = leaf && kind === 'file';
    if (!(expectedFile ? entry?.isFile() : entry?.isDirectory())) {
      throw new Error('Artifact path is missing or has an unexpected filesystem type');
    }
  }
  return path;
}
