import http from 'node:http';
import { once } from 'node:events';

/** Real HTTP/SSE transport with deterministic model responses, never a live model. */
export async function startOpenAIModelFixture(options = {}) {
  const mode = options.mode ?? 'text';
  const requests = [];
  const sockets = new Set();
  const waiters = new Set();
  const toolName = options.toolName ?? 'sum';
  const args = options.args ?? { a: 2, b: 3 };
  let closed = false;

  function notify() {
    for (const waiter of waiters) waiter();
  }

  const server = http.createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 1_048_576) { response.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      notify();
      if (mode === 'http-error') {
        response.writeHead(options.status ?? 400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Controlled fixture rejection.', type: 'invalid_request_error' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      response.flushHeaders();
      const requestNumber = requests.length;
      function chunk(delta, finishReason = null) {
        response.write(`data: ${JSON.stringify({ id: `fixture-${requestNumber}`, object: 'chat.completion.chunk', created: 1,
          model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
      }
      chunk({ role: 'assistant', content: '' });
      if (mode === 'slow') return;
      if (mode === 'incomplete') {
        chunk({ content: 'Unfinished' });
        response.end('data: [DONE]\n\n');
        return;
      }
      const hasToolResult = body.messages?.some(message => message.role === 'tool');
      const toolMode = ['tool', 'invalid-tool', 'loop'].includes(mode);
      if (toolMode && (!hasToolResult || mode === 'loop')) {
        const argumentsObject = mode === 'invalid-tool' ? { a: 'not-a-number', b: 3 } : args;
        const encoded = JSON.stringify(argumentsObject);
        const split = Math.max(1, Math.floor(encoded.length / 2));
        chunk({ tool_calls: [{ index: 0, id: `call-${requestNumber}`, type: 'function', function: { name: toolName, arguments: encoded.slice(0, split) } }] });
        chunk({ tool_calls: [{ index: 0, function: { arguments: encoded.slice(split) } }] });
        chunk({}, 'tool_calls');
      } else {
        const text = options.text ?? (toolMode ? '5' : 'Asterport fixture response.');
        const split = Math.max(1, Math.floor(text.length / 2));
        chunk({ content: text.slice(0, split) });
        chunk({ content: text.slice(split) });
        chunk({}, 'stop');
      }
      response.write(`data: ${JSON.stringify({ id: `fixture-${requestNumber}`, object: 'chat.completion.chunk', created: 1,
        model: body.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
      response.end('data: [DONE]\n\n');
    } catch {
      if (!response.headersSent) response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Malformed fixture request.' } }));
    }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    async waitForRequest(count = 1, timeoutMs = 5000) {
      if (requests.length >= count) return requests[count - 1];
      if (closed) throw new Error('Fixture is closed.');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(check); reject(new Error('Fixture request timed out.')); }, timeoutMs);
        function check() {
          if (requests.length < count && !closed) return;
          clearTimeout(timer);
          waiters.delete(check);
          if (requests.length >= count) resolve(requests[count - 1]);
          else reject(new Error('Fixture closed before request.'));
        }
        waiters.add(check);
        check();
      });
    },
    async close() {
      closed = true;
      notify();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
