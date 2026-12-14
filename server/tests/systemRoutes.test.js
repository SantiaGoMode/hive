// HTTP tests for /api/system/metrics (issue #31). Mounts the system router on a
// bare express app (no auth middleware) and exercises it with supertest.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const db = require('../db');
const systemRouter = require('../routes/system');

const app = express();
app.use(express.json());
app.use('/api/system', systemRouter);

describe('GET /api/system/metrics', () => {
  it('returns an operational snapshot with the expected shape', async () => {
    const res = await request(app).get('/api/system/metrics');
    assert.equal(res.status, 200);
    const b = res.body;
    assert.equal(typeof b.uptime_s, 'number');
    assert.equal(typeof b.pid, 'number');
    assert.match(b.node_version, /^v\d/);
    assert.ok('memory' in b);
    assert.ok('active_colony_runs' in b);
    assert.ok('scheduled_tasks' in b);
    assert.equal(typeof b.scheduler_lifecycle.scheduler.running, 'boolean');
    assert.equal(typeof b.scheduler_lifecycle.scheduler.tick_count, 'number');
    assert.equal(typeof b.ollama.reachable, 'boolean');
    assert.equal(typeof b.ollama.url, 'string');
    assert.equal(typeof b.ollama.loaded_models, 'number');
    assert.ok(Array.isArray(b.ollama.loaded_model_details));
    assert.equal(b.gateway, undefined);
    assert.ok(Array.isArray(b.recent_logs));
  });

  it('returns sanitized loaded Ollama model details', async () => {
    const savedFetch = global.fetch;
    global.fetch = async (url) => {
      if (String(url).includes('/api/ps')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [{
              name: 'llama3.2:3b',
              model: 'llama3.2:3b',
              size: 2019393189,
              size_vram: 1024,
              expires_at: '2026-07-01T12:00:00Z',
              details: { parameter_size: '3.2B', quantization_level: 'Q4_K_M', family: 'llama' },
            }],
          }),
        };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    };
    try {
      const res = await request(app).get('/api/system/metrics').expect(200);
      assert.equal(res.body.ollama.reachable, true);
      assert.equal(res.body.ollama.loaded_models, 1);
      assert.deepEqual(res.body.ollama.loaded_model_details, [{
        name: 'llama3.2:3b',
        model: 'llama3.2:3b',
        size: 2019393189,
        size_vram: 1024,
        expires_at: '2026-07-01T12:00:00Z',
        parameter_size: '3.2B',
        quantization_level: 'Q4_K_M',
      }]);
    } finally {
      global.fetch = savedFetch;
    }
  });

  it('surfaces recent swallowed errors in recent_logs', async () => {
    const { logSwallowed } = require('../lib/logSwallowed');
    require('../lib/logger')._resetLogs();
    logSwallowed('systemRoutesTest:probe', new Error('synthetic failure'));
    const res = await request(app).get('/api/system/metrics');
    const hit = res.body.recent_logs.find(l => l.event === 'systemRoutesTest:probe');
    assert.ok(hit, 'swallowed error appears in metrics ring buffer');
    assert.equal(hit.component, 'swallowed');
  });
});

describe('other /api/system endpoints (#47)', () => {
  it('GET /diagnostics returns a redacted support bundle', async () => {
    const logger = require('../lib/logger');
    logger._resetLogs();
    logger.logger.error('diagnostics-test', 'failure', {
      apiKey: 'must-not-leak',
      authorization: 'Bearer must-also-not-leak',
    });
    const res = await request(app).get('/api/system/diagnostics').expect(200);
    const blob = JSON.stringify(res.body);
    assert.equal(res.body.format, 'hive-support-diagnostics');
    assert.equal(typeof res.body.hive.schema_version, 'number');
    assert.equal(res.body.database.integrity.ok, true);
    assert.equal(res.body.database.pragmas.foreign_keys, true);
    assert.equal(typeof res.body.database.colony_event_state.runs_without_events, 'number');
    assert.equal(res.body.compatibility, undefined);
    assert.match(res.headers['content-disposition'], /^attachment;/);
    assert.ok(!blob.includes('must-not-leak'));
    assert.ok(!blob.includes('must-also-not-leak'));
    assert.ok(!blob.includes(process.env.HIVE_DB_PATH));
  });

  it('lists automation jobs without payloads and replays only dead letters', async () => {
    const id = `system-job-${Date.now()}`;
    db.prepare(`
      INSERT INTO automation_jobs
        (id, kind, source, idempotency_key, payload, policy, status, attempt, max_attempts)
      VALUES (?, 'system-test-unregistered', 'test', ?, ?, '{}', 'dead_letter', 1, 1)
    `).run(id, id, JSON.stringify({ secretPrompt: 'do not expose this' }));
    try {
      const listed = await request(app).get('/api/system/automation/jobs?status=dead_letter').expect(200);
      const row = listed.body.jobs.find(job => job.id === id);
      assert.ok(row);
      assert.equal(row.has_payload, true);
      assert.equal(row.payload, undefined);
      assert.ok(!JSON.stringify(listed.body).includes('do not expose this'));
      await request(app).post(`/api/system/automation/jobs/${id}/replay`).expect(200);
      assert.equal(db.prepare('SELECT status FROM automation_jobs WHERE id=?').get(id).status, 'queued');
      await request(app).post(`/api/system/automation/jobs/${id}/replay`).expect(409);
    } finally {
      db.prepare('DELETE FROM automation_jobs WHERE id=?').run(id);
    }
  });

  it('POST /model/stop requires a model', async () => {
    const res = await request(app).post('/api/system/model/stop').send({}).expect(400);
    assert.match(res.body.error, /model is required/i);
  });

  it('GET /ngrok/status reports not-running by default', async () => {
    const res = await request(app).get('/api/system/ngrok/status').expect(200);
    assert.equal(res.body.running, false);
  });

  it('POST /ngrok/start 400s when no authtoken is configured', async () => {
    const saved = process.env.NGROK_AUTHTOKEN;
    delete process.env.NGROK_AUTHTOKEN;
    try {
      const res = await request(app).post('/api/system/ngrok/start').expect(400);
      assert.match(res.body.error, /Auth Token is not configured/i);
    } finally {
      if (saved === undefined) delete process.env.NGROK_AUTHTOKEN; else process.env.NGROK_AUTHTOKEN = saved;
    }
  });
});
