const { setTimeout: delay } = require('node:timers/promises');

// The durable queue dispatches across multiple event-loop turns. Wait for
// the persisted transition, leaving outcome assertions to each test.
async function waitForRun(read) {
  const deadline = Date.now() + 5000;
  let row = read();
  while (['queued', 'running'].includes(row?.status) && Date.now() < deadline) {
    await delay(10);
    row = read();
  }
  return row;
}

module.exports = { waitForRun };
