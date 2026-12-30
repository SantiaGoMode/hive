// Run after npm run build. Requires Chrome. Use --live for real local Ollama models.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const WebSocket = require('ws');

const host = '127.0.0.1';
const tabs = 10;
const clients = 32;
const jobs = 12;
const deadline = 7500;
const live = process.argv.includes('--live');
const models = live ? (process.env.HIVE_STRESS_MODELS || 'qwen3:8b,mistral:7b').split(',').map(m => m.trim()) : ['stress-local'];
const model = models[0];
const generationDeadline = live ? 100000 : deadline;
const calls = [];
const promptFor = (type, i) => live
  ? 'Return only the integer ' + (5300 + { ui: 0, socket: tabs, scheduled: tabs + clients }[type] + i) + '. No other text or formatting.'
  : type + '-' + i;
const expected = prompt => live ? prompt.match(/\d+/)[0] : 'Answer for ' + prompt;
const observed = {};
let active = 0;
let peak = 0;

async function provider(req, res) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const route = req.url.split('/').pop();
  observed[route] = (observed[route] || 0) + 1;
  res.setHeader('content-type', 'application/json');
  if (route === 'tags') return res.end(JSON.stringify({ models: [{ name: model }] }));
  if (route === 'show') {
    await sleep(150);
    return res.end(JSON.stringify({ capabilities: ['completion', 'tools'] }));
  }
  if (route !== 'chat') return res.end(JSON.stringify({ models: [], version: 'local' }));
  peak = Math.max(peak, ++active);
  try {
    const prompt = JSON.parse(raw).messages.at(-1).content;
    res.setHeader('content-type', 'application/x-ndjson');
    for (const content of ['Answer', ' for', ' ' + prompt]) {
      await sleep(120);
      res.write(JSON.stringify({ model, message: { role: 'assistant', content }, done: false }) + '\n');
    }
    res.end(JSON.stringify({ model, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }) + '\n');
  } finally { active--; }
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

async function until(check, timeout = deadline) {
  const end = Date.now() + timeout;
  do {
    if (await check()) return;
    await sleep(timeout > deadline ? 250 : 50);
  } while (Date.now() < end);
  throw new Error('Condition not met in ' + timeout + ' ms');
}

async function chat(url, token, agent, prompt) {
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/ws/chat/' + agent.id,
    'hive-auth.' + Buffer.from(token).toString('base64url'), { handshakeTimeout: deadline });
  const signal = AbortSignal.timeout(generationDeadline);
  try {
    await once(ws, 'open', { signal });
    let answer = '';
    const response = new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('close', () => reject(new Error('Chat closed early')));
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      ws.on('message', data => {
        const f = JSON.parse(data);
        if (f.type === 'chunk') answer += f.content;
        if (f.type === 'error') reject(new Error(f.message));
        if (f.type === 'done') resolve(f.sessionId);
      });
    });
    ws.send(JSON.stringify({ type: 'chat', model: agent.model, reasoning: false, messages: [{ role: 'user', content: prompt }] }));
    assert.ok(await response);
    assert.equal(answer.trim(), expected(prompt));
  } finally { ws.close(); }
}

async function main() {
  assert.ok(fs.existsSync('client/dist/index.html'), 'Run npm run build first');
  const ollama = 'http://' + host + ':11434';
  if (live) {
    const res = await fetch(ollama + '/api/tags', { signal: AbortSignal.timeout(deadline) });
    const installed = (await res.json()).models;
    for (const name of models) {
      assert.ok(installed.some(m => m.name === name && !m.remote_host && !m.remote_model), 'Local model required: ' + name);
    }
    console.log('Real Ollama', models, 'generation limit', generationDeadline, 'ms');
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-stress-'));
  const fixture = live ? null : http.createServer(provider);
  const endpoint = live ? ollama : 'http://' + host + ':' + await listen(fixture);
  const reserve = http.createServer();
  const port = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  const url = 'http://' + host + ':' + port;
  // Reuse the setup connections for the burst. Allow all 120 dashboard
  // requests and all scheduled jobs to be in flight together, but don't
  // open another connection per poll while responses are being consumed.
  const pool = new http.Agent({ keepAlive: true, maxSockets: 120 + jobs });
  const child = fork('server/index.js', [], {
    execArgv: live ? ['--require', require.resolve('./observe-ollama.cjs')] : [],
    env: { PATH: process.env.PATH, HOME: home, HIVE_HOME: home, HIVE_DB_PATH: path.join(home, 'test.db'),
      HIVE_BIND_HOST: host, PORT: String(port) },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  if (live) child.on('message', msg => {
    if (msg.event === 'start') {
      observed.chat = (observed.chat || 0) + 1;
      peak = Math.max(peak, ++active);
      if (observed.chat === 1) console.log('First request', msg);
    } else if (msg.event === 'end') {
      active--;
      calls.push(msg);
      if (calls.length % 10 === 0 || msg.error) console.log('Responses', calls.length, msg);
    }
  });
  let browser;
  let peakHttp = 0;
  const errors = [];
  const times = {};
  async function timed(label, fn) {
    const limit = ['uiChat', 'socket', 'schedule'].includes(label) ? generationDeadline : deadline;
    const start = performance.now();
    try {
      await fn();
      const elapsed = Math.round(performance.now() - start);
      assert.ok(elapsed <= limit, `Exceeded ${limit} ms (${elapsed} ms)`);
      (times[label] ||= []).push(elapsed);
    } catch (e) {
      const cause = e.cause?.code || e.cause?.message;
      errors.push(label + ' ' + e.message.split('\n')[0] + (cause ? ' (' + cause + ')' : ''));
    }
  }
  try {
    await until(async () => {
      if (child.exitCode !== null) throw new Error('Hive failed to start');
      return fetch(url + '/readyz').then(r => r.ok).catch(() => false);
    });
    const token = fs.readFileSync(path.join(home, 'auth_token'), 'utf8').trim();
    function api(route, method = 'GET', body) {
      return new Promise((resolve, reject) => {
        const req = http.request(url + '/api/' + route, {
          agent: pool, method, signal: AbortSignal.timeout(deadline),
          headers: { 'x-hive-auth-token': token, 'content-type': 'application/json' },
        }, res => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { data += chunk; });
          res.on('error', reject);
          res.on('end', () => {
            try {
              assert.ok(res.statusCode >= 200 && res.statusCode < 300, route + ' HTTP ' + res.statusCode);
              resolve(JSON.parse(data));
            } catch (error) { reject(error); }
          });
        });
        req.on('socket', () => {
          peakHttp = Math.max(peakHttp, Object.values(pool.sockets).reduce((n, sockets) => n + sockets.length, 0));
        });
        req.on('error', reject);
        req.end(JSON.stringify(body));
      });
    }
    await api('config', 'PUT', { ollama_url: endpoint });
    await api('system/setup/complete', 'POST');
    const agents = await Promise.all(Array.from({ length: tabs + clients }, (_, i) =>
      api('agents', 'POST', { name: 'Tester ' + i, model: models[i % models.length], tools: [],
        ...(live ? { temperature: 0, max_tokens: 64, reasoning: false } : {}) })));
    const schedules = await Promise.all(agents.slice(0, jobs).map((a, i) => api('schedules', 'POST', {
      label: 'Task ' + i, agent_id: a.id, enabled: false, cron_expr: '0 1 * * *', prompt: promptFor('scheduled', i),
    })));
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext();
    await ctx.addInitScript(({ url, token }) => {
      if (location.origin === url) sessionStorage.setItem('hive.authToken', token);
    }, { url, token });
    const pages = await Promise.all(Array.from({ length: tabs }, () => ctx.newPage()));
    const ready = new Set();
    let historyReads = 0;
    const notifications = pages.map(() => new Set());
    await Promise.all(pages.map((p, i) => timed('open', async () => {
      p.on('pageerror', e => errors.push(e.message));
      p.on('websocket', ws => {
        if (!ws.url().endsWith('/ws/activity')) return;
        ws.on('framereceived', ({ payload }) => {
          const frame = JSON.parse(payload);
          if (frame.type !== 'session_saved') return;
          if (notifications[i].has(frame.agentId)) errors.push('Duplicate save on tab ' + i);
          notifications[i].add(frame.agentId);
        });
      });
      p.on('request', r => { if (r.url().includes('/api/sessions/')) historyReads++; });
      p.setDefaultTimeout(deadline);
      await p.goto(url + '/chat/' + agents[i].id);
      await p.getByPlaceholder('Message…').waitFor();
      const thinking = p.locator('button[title^="Live thinking enabled"]');
      if (live && await thinking.count()) await thinking.click();
      ready.add(i);
    })));
    console.log('Ready tabs', ready.size, '/', tabs);
    const tasks = agents.slice(tabs).map((a, i) => timed('socket', () => chat(url, token, a, promptFor('socket', i))));
    for (const [i, page] of pages.entries()) {
      tasks.push(timed('browserRead', () => page.evaluate(async ms => {
        const res = await fetch('/api/agents', { signal: AbortSignal.timeout(ms),
          headers: { 'x-hive-auth-token': sessionStorage.getItem('hive.authToken') } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await res.json();
      }, deadline)));
      if (!ready.has(i)) continue;
      tasks.push(timed('uiChat', async () => {
        const input = page.getByPlaceholder('Message…');
        const prompt = promptFor('ui', i);
        await input.fill(prompt);
        await input.press('Enter');
        await page.getByText(expected(prompt), { exact: true }).first().waitFor({ timeout: generationDeadline });
      }));
    }
    tasks.push(...schedules.map((s, i) => timed('schedule', async () => {
      const route = 'schedules/' + s.id;
      await api(route + '/run-now', 'POST');
      await until(async () => {
        const row = await api(route);
        if (!row.run_count) return false;
        assert.ok(!row.last_error, row.last_error);
        assert.equal(row.last_output.trim(), expected(promptFor('scheduled', i)));
        return true;
      }, generationDeadline);
    })));
    for (let n = 0; n < 40; n++) {
      tasks.push(timed('metrics', () => api('system/metrics')));
      tasks.push(timed('models', () => api('models')));
      tasks.push(timed('roster', () => api('agents')));
    }
    await Promise.all(tasks);
    await Promise.all(agents.map((a, i) => timed('transcript', async () => {
      const list = await api('sessions/' + a.id);
      assert.equal(list.length, 1);
      const { messages } = await api('sessions/' + a.id + '/' + list[0].id);
      const prompt = i < tabs ? promptFor('ui', i) : promptFor('socket', i - tabs);
      assert.deepEqual(messages.map(m => [m.role, m.content.trim()]), [['user', prompt], ['assistant', expected(prompt)]]);
    })));
    await timed('activity', () => until(() => notifications.every(ids => agents.every(a => ids.has(a.id)))));
    if (live) await timed('provider', async () => {
      await until(() => calls.length >= tabs + clients + jobs);
      for (const c of calls) {
        assert.ok(c.done && c.status === 200 && c.tokens > 0 && models.includes(c.model), JSON.stringify(c));
      }
    });
    const summary = {};
    for (const [k, v] of Object.entries(times)) {
      v.sort((a, b) => a - b);
      summary[k] = { passed: v.length, p95Ms: v[Math.ceil(v.length * .95) - 1], maxMs: v.at(-1) };
    }
    const savedEvents = notifications.reduce((sum, set) => sum + set.size, 0);
    console.log(JSON.stringify({ summary, observed, ...(live ? { models, calls } : {}), peak, peakHttp, historyReads, savedEvents, failures: errors.length,
      examples: [...new Set(errors)].slice(0, 8) }, null, 2));
    assert.equal(errors.length, 0);
    assert.equal(savedEvents, tabs * agents.length);
    assert.ok(peakHttp >= 120, 'Insufficient HTTP concurrency');
    assert.equal(observed.chat, tabs + clients + jobs);
    assert.ok(peak >= 16, 'Insufficient concurrent load');
  } finally {
    pool.destroy();
    await browser?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    fixture?.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
