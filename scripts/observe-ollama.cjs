// Test-only preload for the isolated Hive child. Observe real Ollama calls
// without redirecting them or substituting any part of the response.
const send = data => { if (process.connected) process.send(data); };
const original = global.fetch;
global.fetch = async function observe(input, init) {
  if (!String(input).endsWith('/api/chat')) return original(input, init);
  const request = JSON.parse(init.body);
  const start = Date.now();
  send({ event: 'start', model: request.model, context: request.options?.num_ctx, think: request.think });
  try {
    const response = await original(input, init);
    const firstMs = Date.now() - start;
    response.clone().text().then(text => {
      const last = JSON.parse(text.trim().split('\n').at(-1));
      send({ event: 'end', model: last.model, context: request.options?.num_ctx, status: response.status,
        done: last.done, promptTokens: last.prompt_eval_count, tokens: last.eval_count,
        loadMs: last.load_duration != null ? Math.round(last.load_duration / 1e6) : undefined,
        firstMs, elapsedMs: Date.now() - start, error: last.error });
    }).catch(error => send({ event: 'end', error: error.message }));
    return response;
  } catch (error) {
    send({ event: 'end', error: error.message });
    throw error;
  }
};
