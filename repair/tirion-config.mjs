export function tirionSettings(baseUrl, model) {
  return `[provider_profiles.ollama]
base_url = ${JSON.stringify(baseUrl)}
authentication = { primary = { source = "none" } }

[model_profiles.local]
provider_profile = "ollama"
base_model = ${JSON.stringify(model)}
reasoning_effort = "off"

[roles]
build = "local"
ask = "local"
`;
}

export function tirionArgs({ cwd, result, instructions }) {
  return [
    '--cd', cwd,
    '--prompt', '-',
    '--deny-tool', '*',
    '--access', 'manual',
    '--shell-sandbox', 'required',
    '--no-subagents',
    '--no-memory-auto-save',
    '--format', 'jsonl',
    '--result-file', result,
    '--prompt-permission-mode', 'fail-on-ask',
    '--instructions-file', instructions,
    '--max-model-requests', '1',
    '--timeout', '80',
  ];
}
