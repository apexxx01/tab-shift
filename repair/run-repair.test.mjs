import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runRepair } from './run-repair.mjs';
import { applyGuard, prepareGuard, readTarget } from './target.mjs';

const component = 'components/RadioGroup/RadioGroup.tsx';
const baseline = new URL(`../fixtures/apg-react/${component}`, import.meta.url);
const guard = 'selected || (idx === 0 && !options.some(option => option.value === current))';
const observation = {
  activeText: 'Submit',
  activeTag: 'BUTTON',
  activeRole: null,
  radioTabIndices: [-1, -1],
};

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'tab-shift-repair-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  const outputDir = join(root, 'receipts');
  const filename = join(workspace, component);
  await mkdir(dirname(filename), { recursive: true });
  await copyFile(baseline, filename);
  return { workspace, relativePath: component, observation, outputDir, filename };
}

test('preserves the model guard verbatim and changes only the pinned attribute', async (t) => {
  const input = await setup(t);
  const original = await readFile(input.filename, 'utf8');
  const before = await readTarget(input.workspace, component);
  const authored = guard.replace('idx === 0', 'idx===0');
  const { bytes, postimageSha256 } = prepareGuard(before, authored);

  await applyGuard(before, bytes);

  const expected = original.replace('tabIndex={selected ? 0 : -1}', `tabIndex={${authored} ? 0 : -1}`);
  assert.equal(await readFile(input.filename, 'utf8'), expected);
  assert.notEqual(before.preimageSha256, postimageSha256);
  assert.deepEqual(await readdir(dirname(input.filename)), ['RadioGroup.tsx']);
  await assert.rejects(readTarget(input.workspace, component), /source-hash-mismatch/);
});

test('holds drift and redacts browser data and machine paths from the receipt', async (t) => {
  const input = await setup(t);
  const privateObservation = 'private-browser-contents';
  await writeFile(input.filename, 'changed source');
  const result = await runRepair({ ...input, observation: privateObservation });

  assert.equal(result.status, 'held');
  assert.equal(result.reason, 'source-hash-mismatch');
  assert.equal(await readFile(input.filename, 'utf8'), 'changed source');
  const receipt = await readFile(result.receiptPath, 'utf8');
  assert.equal(JSON.parse(receipt).reason, result.reason);
  assert.ok(!receipt.includes(privateObservation));
  assert.ok(!receipt.includes(input.workspace));
});

test('holds traversal, linked directories, and linked files', async (t) => {
  const input = await setup(t);
  assert.equal((await runRepair({ ...input, relativePath: `../${component}` })).reason, 'unsafe-target-path');
  const outside = `${input.filename}.outside`;
  await copyFile(input.filename, outside);
  await rm(input.filename);
  await symlink(outside, input.filename);
  assert.equal((await runRepair(input)).reason, 'unsafe-target-path');

  const folder = dirname(input.filename);
  await rm(folder, { recursive: true });
  const alternate = join(input.workspace, 'alternate');
  await mkdir(alternate);
  await copyFile(baseline, join(alternate, 'RadioGroup.tsx'));
  await symlink(alternate, folder);
  assert.equal((await runRepair(input)).reason, 'unsafe-target-path');
  assert.deepEqual(await readFile(join(alternate, 'RadioGroup.tsx')), await readFile(baseline));
});

test('rejects missing evidence, unchanged plans and extra code', async (t) => {
  const input = await setup(t);
  const result = await runRepair({ ...input, observation: { ...observation, radioTabIndices: [0, -1] } });
  assert.equal(result.reason, 'missing-keyboard-failure');
  const target = await readTarget(input.workspace, component);
  assert.throws(() => prepareGuard(target, 'selected'), /unchanged-guard/);
  assert.throws(() => prepareGuard(target, `${guard} || evil()`), /invalid-guard/);
});

test('only one concurrent patch can claim the exact preimage', async (t) => {
  const input = await setup(t);
  const target = await readTarget(input.workspace, component);
  const { bytes } = prepareGuard(target, guard);
  const writes = await Promise.allSettled([applyGuard(target, bytes), applyGuard(target, bytes)]);
  assert.equal(writes.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(writes.filter(({ status }) => status === 'rejected').length, 1);
  assert.deepEqual(await readFile(input.filename), bytes);
});

test('a missing Tirion executable holds an otherwise valid fixture', async (t) => {
  const input = await setup(t);
  const original = process.env.TIRION_BIN;
  process.env.TIRION_BIN = join(input.workspace, 'missing-tirion');
  t.after(() => {
    if (original === undefined) delete process.env.TIRION_BIN;
    else process.env.TIRION_BIN = original;
  });
  const result = await runRepair(input);
  assert.equal(result.status, 'held');
  assert.equal(result.reason, 'tirion-unavailable');
  assert.deepEqual(await readFile(input.filename), await readFile(baseline));
  const receipt = JSON.parse(await readFile(result.receiptPath, 'utf8'));
  assert.equal(receipt.chatRequests, 0);
  assert.ok(!('provider' in receipt));
});
