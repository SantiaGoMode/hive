const { it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Launch real, independent DB initializations. Even the default path in
// these children is under the throwaway directory created by tests/setup.
function legacyHome() {
  fs.mkdirSync(process.env.HIVE_HOME, { recursive: true });
  const home = fs.mkdtempSync(path.join(process.env.HIVE_HOME, 'legacy-'));
  fs.mkdirSync(path.join(home, '.openclaw'));
  fs.writeFileSync(path.join(home, '.openclaw', 'openclaw.json'),
    JSON.stringify({ agents: { list: [{ id: 'legacy', name: 'Legacy' }] } }));
  return home;
}

function boot(home, env = {}, after = '') {
  const code = `
    const db = require('./db');
    const names = db.prepare('SELECT name FROM agents').pluck().all();
    ${after}
    db.close();
    console.log(JSON.stringify(names));
  `;
  const output = execFileSync(process.execPath, ['-e', code], {
    cwd: path.join(__dirname, '..'),
    env: { HOME: home, USERPROFILE: home, ...env },
    encoding: 'utf8',
  });
  return JSON.parse(output.trim().split('\n').at(-1));
}

it('imports once on first boot and respects deletion even when upgrading an unmarked database', () => {
  const home = legacyHome();
  assert.deepEqual(boot(home, {}, "db.exec('DELETE FROM agents')"), ['Legacy']);
  assert.deepEqual(boot(home, {}, "db.exec(\"DELETE FROM app_settings WHERE key='legacy_agents_imported_v1'\")"), []);
  assert.deepEqual(boot(home), []);
});

it('isolates custom homes, database overrides and tests from OS legacy data', () => {
  const home = legacyHome();
  assert.deepEqual(boot(home, { HIVE_HOME: path.join(home, 'custom') }), []);
  assert.deepEqual(boot(home, { HIVE_DB_PATH: path.join(home, 'custom.db') }), []);
  assert.deepEqual(boot(home, { NODE_ENV: 'test', HIVE_IMPORT_LEGACY: '1', HIVE_HOME: path.join(home, 'test') }), []);
  const optedIn = { HIVE_IMPORT_LEGACY: '1', HIVE_HOME: path.join(home, 'opt-in') };
  assert.deepEqual(boot(home, optedIn, "db.exec('DELETE FROM agents')"), ['Legacy']);
  assert.deepEqual(boot(home, optedIn), []);
});
