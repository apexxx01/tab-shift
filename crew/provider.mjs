import { randomUUID } from 'node:crypto';

export function buildProvider({ mode, emit }) {
  return {
    id: 'tab-shift',
    supports: ['text'],
    async generate({ agent, messages, tools }) {
      const agentId = agent.id;
      const toolName = { probe: 'run_probe', verifier: 'run_verifier' }[agentId];
      if (!toolName || tools.length !== 1 || tools[0].name !== toolName) {
        throw new Error('Unexpected agent or tools');
      }
      const reply = messages.findLast((entry) => entry.role === 'tool');
      if (!reply) {
        emit({ kind: 'agent.delegated', agent: agentId, tool: toolName });
        return { content: '', toolCalls: [{ id: randomUUID(), name: toolName, arguments: {} }] };
      }

      const started = performance.now();
      const content = mode === 'live'
        ? await summarize(reply.content)
        : JSON.stringify({ scripted: true, evidence: reply.content });
      emit({
        kind: 'agent.assessed', agent: agentId, mode,
        model: mode === 'live' ? 'qwen3:4b' : 'scripted',
        durationMs: Math.round(performance.now() - started),
      });
      return { content };
    },
  };
}

async function summarize(evidence) {
  const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen3:4b',
      messages: [
        { role: 'system', content: 'Describe the provided keyboard focus or verification result in one short sentence. Stick to the observed browser data.' },
        { role: 'user', content: JSON.stringify(evidence).slice(0, 5000) },
      ],
      stream: false,
      think: false,
      options: { num_ctx: 4096, num_predict: 96, temperature: 0 },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error('Ollama returned HTTP ' + response.status);
  const { message } = await response.json();
  if (typeof message?.content !== 'string' || !message.content.trim()) {
    throw new Error('Ollama returned an empty assessment');
  }
  return message.content.trim();
}
