#!/usr/bin/env node
// Hive v2 Agent Harness Evaluation & Transcript Audit CLI
//
// Examples:
//   npm run eval
//   npm run eval -- --json
//   npm run eval -- --filter compaction
//   npm run eval -- --replay-db --limit 10
//   npm run eval -- --replay-session <sessionId>

const { runEvalSuite, auditStoredSessions } = require('../server/lib/evalHarness');

function parseArgs(argv) {
  const args = { json: false, filter: null, replayDb: false, replaySession: null, limit: 20 };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--json') args.json = true;
    else if (tok === '--replay-db') args.replayDb = true;
    else if (tok === '--replay-session') args.replaySession = argv[++i] || null;
    else if (tok === '--filter') args.filter = argv[++i] || null;
    else if (tok === '--limit') args.limit = parseInt(argv[++i], 10) || 20;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.replayDb || args.replaySession) {
    const audits = auditStoredSessions({ sessionId: args.replaySession, limit: args.limit });
    if (args.json) {
      console.log(JSON.stringify({ count: audits.length, sessions: audits }, null, 2));
      return;
    }
    if (audits.length === 0) {
      console.log('No matching SQLite chat sessions found.');
      return;
    }
    console.log(`Audited ${audits.length} SQLite chat session(s):\n`);
    for (const s of audits) {
      const icon = s.healthy ? 'PASS' : 'WARN';
      console.log(`[${icon}] ${s.session_id} (${s.agent_id}) — ${s.user_turns} user / ${s.assistant_turns} assistant / ${s.tool_calls} tools / ~${s.estimated_tokens} tok`);
      if (s.warnings.length) {
        for (const w of s.warnings) console.log(`       ! ${w}`);
      }
    }
    return;
  }

  const report = await runEvalSuite({ filter: args.filter });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Hive Agent Harness Eval — ${report.passed}/${report.total} passed (${report.duration_ms}ms)\n`);
    for (const r of report.results) {
      console.log(`[${r.passed ? 'PASS' : 'FAIL'}] ${r.name} (${r.duration_ms}ms)`);
      if (r.detail) console.log(`       ${r.detail}`);
    }
  }
  if (!report.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err?.stack || err?.message || err);
  process.exit(1);
});
