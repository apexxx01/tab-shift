import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const model = 'qwen3:4b';
export const contextTokens = 8192;
const maxBodyBytes = 512 * 1024;
const schema = {
  type: 'object',
  required: ['condition'],
  additionalProperties: false,
  properties: { condition: { type: 'string' } },
};
const allowed = new Set([
  'POST /api/chat', 'POST /api/show', 'GET /api/tags', 'GET /api/version', 'GET /api/ps',
]);

function readBody(request) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBodyBytes) {
        reject(new Error('Request too large'));
        request.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    request.once('error', reject);
    request.once('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function startOllamaBridge({ signal }) {
  const controller = new AbortController();
  const upstreamSignal = AbortSignal.any([controller.signal, signal]);
  let chatRequests = 0;

  const server = createServer(async (request, response) => {
    if (!allowed.has(`${request.method} ${request.url}`)) {
      response.writeHead(404).end();
      return;
    }

    try {
      let body;
      if (request.method === 'POST') {
        const payload = JSON.parse(await readBody(request));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          response.writeHead(400).end();
          return;
        }
        if (request.url === '/api/chat') {
          if (chatRequests++ !== 0) {
            response.writeHead(429).end();
            return;
          }
          body = JSON.stringify({
            model,
            messages: payload.messages,
            stream: payload.stream,
            think: false,
            keep_alive: '5m',
            format: schema,
            options: { num_ctx: contextTokens, num_predict: 128, temperature: 0 },
          });
        } else {
          body = JSON.stringify({ model });
        }
      }
      const remote = await fetch(`http://127.0.0.1:11434${request.url}`, {
        method: request.method,
        body,
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: upstreamSignal,
      });
      response.writeHead(remote.status, {
        'Content-Type': remote.headers.get('content-type') ?? 'application/json',
      });
      if (remote.body) await pipeline(Readable.fromWeb(remote.body), response);
      else response.end();
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api`,
    get chatRequests() { return chatRequests; },
    async close() {
      controller.abort();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}
