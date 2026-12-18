import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { contextTokens, model, startOllamaBridge } from './ollama-bridge.mjs';
import { applyGuard, prepareGuard, readTarget, RepairHold } from './target.mjs';
import { tirionArgs, tirionSettings } from './tirion-config.mjs';

const instructions =
  'Return a JSON object whose condition field is one JavaScript Boolean expression. ' +
  'Use no markdown. Do not add a ternary or numbers for return values.\n';

function formatObservation(observation) {
  if (typeof observation === 'string' && /^[ -~]{1,240}$/.test(observation)) {
    return JSON.stringify(observation);
  }
  if (observation?.activeText !== 'Submit' || observation?.activeTag !== 'BUTTON' ||
      observation?.activeRole !== null || !Array.isArray(observation?.radioTabIndices) ||
      observation.radioTabIndices.length !== 2 ||
      !observation.radioTabIndices.every((index) => index === -1)) {
    throw new RepairHold('missing-keyboard-failure');
  }
  const { activeText, activeTag, activeRole, radioTabIndices } = observation;
  return JSON.stringify({ activeText, activeTag, activeRole, radioTabIndices });
}

function repairPrompt(observed) {
  return `Playwright focus after Tab (browser data): ${observed}
The pinned RadioGroup has tabIndex={selected ? 0 : -1}.
Which radio in a group gets the single tab stop? Write the JavaScript Boolean expression using variables selected, idx, options, current. It should be true if selected is true OR if the current index idx equals 0 AND no option object has .value equal to current. Test no matching option using a negated call to options.some with an arrow callback parameter named option. Use parentheses to group the fallback condition. Output just the Boolean condition as JSON property condition, with no ternary, no tabIndex, and no assignment.\n`;
}

async function launchTirion(binary, args, prompt, home, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: { PATH: process.env.PATH, TIRION_HOME: home, TIRION_OFFLINE: '1' },
      signal,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.once('error', reject);
    child.once('close', resolve);
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

async function proposeGuard(prompt, scratch, receipt) {
  const home = join(scratch, 'tirion-home');
  const cwd = join(scratch, 'workspace');
  const config = join(home, 'config');
  const result = join(scratch, 'result.json');
  const instructionsPath = join(scratch, 'instructions.txt');
  const binary = process.env.TIRION_BIN || 'tirion';
  const signal = AbortSignal.timeout(95_000);
  let bridge;
  await Promise.all([mkdir(config, { recursive: true }), mkdir(cwd)]);
  await writeFile(instructionsPath, instructions);
  try {
    bridge = await startOllamaBridge({ signal });
    await writeFile(join(config, 'user-settings.toml'), tirionSettings(bridge.baseUrl, model));
    try {
      receipt.tirionExit = await launchTirion(binary, tirionArgs({
        cwd, result, instructions: instructionsPath,
      }), prompt, home, signal);
    } catch (error) {
      if (error.code === 'ENOENT') throw new RepairHold('tirion-unavailable');
      if (signal.aborted) throw new RepairHold('tirion-timeout');
      throw new RepairHold('tirion-launch-failed');
    }

    if (receipt.tirionExit !== 0) throw new RepairHold('tirion-failed');
    const resultInfo = await lstat(result);
    if (!resultInfo.isFile() || resultInfo.size > 128_000) throw new RepairHold('invalid-tirion-result');
    const payload = JSON.parse(await readFile(result, 'utf8'));
    const turnUsage = payload?.usage?.turn;
    const [request] = turnUsage?.provider_requests ?? [];
    if (bridge.chatRequests !== 1 || payload?.provider !== 'ollama' ||
        payload.effective_model !== model || payload.exit_classification !== 'success' ||
        payload.outcome?.status !== 'completed' || payload.stop_reason !== 'end_turn' ||
        payload.tools?.calls !== 0 || payload.model_steps !== 1 ||
        turnUsage?.provider_requests?.length !== 1 ||
        request?.wire_protocol !== 'ollama_chat' || request?.served_model !== model ||
        request?.response_accepted !== true || request?.settlement !== 'settled' ||
        !Number.isInteger(request.input_tokens) || !Number.isInteger(request.output_tokens) ||
        request.input_tokens < 1 || request.output_tokens < 1 ||
        request.input_tokens + request.output_tokens > contextTokens ||
        typeof payload.final_text !== 'string' || payload.final_text.length > 500) {
      throw new RepairHold('unverified-model-response');
    }

    receipt.provider = 'ollama';
    receipt.model = model;
    receipt.transport = 'loopback';
    receipt.contextTokens = contextTokens;
    receipt.toolCalls = payload.tools.calls;
    receipt.modelSteps = payload.model_steps;
    receipt.inputTokens = request.input_tokens;
    receipt.outputTokens = request.output_tokens;
    const answer = JSON.parse(payload.final_text);
    if (!answer || Object.keys(answer).length !== 1 || typeof answer.condition !== 'string') {
      throw new RepairHold('invalid-guard-response');
    }
    return answer.condition;
  } catch (error) {
    if (error instanceof SyntaxError) throw new RepairHold('invalid-tirion-result');
    throw error;
  } finally {
    if (bridge) {
      receipt.chatRequests = bridge.chatRequests;
      await bridge.close();
    }
  }
}

async function writeReceipt(stagedPath, receipt) {
  await writeFile(stagedPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
}

export async function runRepair({ workspace, relativePath, observation, outputDir } = {}) {
  const started = Date.now();
  const evidence = { schemaVersion: 1 };
  let result = { status: 'held' };
  let scratch;
  let stagedReceipt;
  let receiptPath;
  try {
    if (typeof outputDir !== 'string' || outputDir.length === 0) {
      throw new RepairHold('missing-receipt-directory');
    }
    const output = resolve(outputDir);
    await mkdir(output, { recursive: true });
    if (!(await lstat(output)).isDirectory()) throw new RepairHold('unsafe-receipt-directory');
    const stem = `repair-${randomUUID()}`;
    stagedReceipt = join(output, `.${stem}.json`);
    receiptPath = join(output, `${stem}.json`);

    const observed = formatObservation(observation);
    const target = await readTarget(workspace, relativePath);
    result.path = target.relativePath;
    result.preimageSha256 = target.preimageSha256;

    scratch = await mkdtemp(join(tmpdir(), 'tab-shift-tirion-'));
    const condition = await proposeGuard(repairPrompt(observed), scratch, evidence);
    const { bytes, postimageSha256 } = prepareGuard(target, condition);
    const patched = { ...result, status: 'patched', postimageSha256, provider: evidence.provider };
    await writeReceipt(stagedReceipt, { ...evidence, ...patched, elapsedMs: Date.now() - started });
    await applyGuard(target, bytes);
    result = patched;
  } catch (error) {
    result.reason = error instanceof RepairHold ? error.message : 'repair-io-failed';
    if (evidence.provider) result.provider = evidence.provider;
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  if (receiptPath) {
    try {
      if (result.status === 'held') {
        await writeReceipt(stagedReceipt, { ...evidence, ...result, elapsedMs: Date.now() - started });
      }
      await rename(stagedReceipt, receiptPath);
      result.receiptPath = receiptPath;
    } catch {
      await rm(stagedReceipt, { force: true }).catch(() => {});
      if (result.status === 'patched') result = { ...result, status: 'held' };
      result.reason ??= 'receipt-unavailable';
    }
  }
  return result;
}
