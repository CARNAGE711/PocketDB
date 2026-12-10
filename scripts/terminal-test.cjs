/* Integrated terminal test (run with: node scripts/terminal-test.cjs)
 * Exercises the main-process terminal manager without Electron.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTerminalManager } = require('../electron/terminal.cjs');

const tmp = path.join(os.tmpdir(), 'pocketdb-terminal-' + Date.now());
fs.mkdirSync(tmp, { recursive: true });
let passed = 0;
const ok = (name, cond, detail) => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('ok  ', name);
};

const events = [];
const sender = {
  send(channel, payload) {
    assert.strictEqual(channel, 'terminal:event');
    events.push(payload);
  },
  isDestroyed: () => false,
};

const waitForEvent = async (predicate, timeoutMs = 15000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for terminal event. Got: ${events.map((e) => e.type).join(', ')}`);
};

const textFor = (sessionId) =>
  events
    .filter((event) => event.id === sessionId && event.type === 'data')
    .map((event) => event.text)
    .join('');

(async () => {
  const manager = createTerminalManager({ defaultCwd: tmp });

  const session = manager.create({ cwd: tmp, sender });
  ok('terminal session created', session.id.startsWith('term_'));
  ok('terminal cwd resolved', session.cwd === path.resolve(tmp), session.cwd);
  ok('terminal reports a shell', typeof session.shell === 'string' && session.shell.length > 0);

  /* ---- stdout / stderr / exit codes ---- */
  const marker = 'POCKETDB_TERM_OK';
  const run1 = manager.run({
    id: session.id,
    command: `node -e "console.log('${marker}')"`,
  });
  ok('command starts', run1.started === true);
  const exit1 = await waitForEvent((event) => event.id === session.id && event.type === 'exit');
  ok('stdout is streamed', textFor(session.id).includes(marker), textFor(session.id));
  ok('clean command exits 0', exit1.code === 0, `code ${exit1.code}`);

  const beforeErrorCount = events.length;
  manager.run({
    id: session.id,
    command: `node -e "console.error('TERM_STDERR'); process.exit(3)"`,
  });
  const exit2 = await waitForEvent(
    (event) => event.id === session.id && event.type === 'exit' && events.indexOf(event) >= beforeErrorCount
  );
  ok('stderr is streamed', textFor(session.id).includes('TERM_STDERR'));
  ok('non-zero exit code is reported', exit2.code === 3, `code ${exit2.code}`);

  /* ---- built-ins manage the cwd ---- */
  const sub = path.join(tmp, 'sub');
  fs.mkdirSync(sub);
  events.length = 0;
  manager.run({ id: session.id, command: 'cd sub' });
  const cdExit = await waitForEvent((event) => event.type === 'exit');
  const cwdEvent = events.find((event) => event.type === 'cwd');
  ok('cd is a built-in and succeeds', cdExit.code === 0);
  ok('cd updates the working directory', cwdEvent && cwdEvent.cwd === path.resolve(sub), JSON.stringify(cwdEvent));
  events.length = 0;
  manager.run({ id: session.id, command: 'pwd' });
  await waitForEvent((event) => event.type === 'exit');
  ok('pwd prints the working directory', textFor(session.id).includes(path.resolve(sub)));

  manager.run({ id: session.id, command: 'clear' });
  ok('clear emits a clear event', events.some((event) => event.type === 'clear'));

  /* ---- repeated command rejection while running ---- */
  events.length = 0;
  manager.run({
    id: session.id,
    command: `node -e "setInterval(() => console.log('tick'), 50)"`,
  });
  await waitForEvent((event) => event.type === 'data' && event.text.includes('tick'));
  assert.throws(() => manager.run({ id: session.id, command: 'node -v' }), /already running/);
  ok('second command is rejected while one runs', true);

  /* ---- stop kills the process tree ---- */
  const stop = manager.stop({ id: session.id });
  ok('stop acknowledges', stop.stopped === true);
  const stopExit = await waitForEvent(
    (event) => event.type === 'exit' && event.stopped === true,
    15000
  );
  ok('stopped command reports stopped', stopExit.stopped === true, JSON.stringify(stopExit));

  /* ---- input path + missing directories ---- */
  const inputResult = manager.input({ id: session.id, data: 'x' });
  ok('input with no process is a no-op', inputResult.ok === false && inputResult.reason === 'no-process');
  assert.throws(() => manager.setCwd(session.id, path.join(tmp, 'missing-folder')), /does not exist/);
  ok('invalid cwd is rejected', true);

  /* ---- dispose ---- */
  manager.dispose({ id: session.id });
  assert.throws(() => manager.run({ id: session.id, command: 'pwd' }), /closed|Reopen/);
  ok('disposed session cannot run', true);
  ok('shutdownAll tolerates an empty registry', (() => {
    manager.shutdownAll();
    return true;
  })());

  console.log(`\nALL ${passed} TERMINAL TESTS PASSED`);
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((err) => {
  console.error(err);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
