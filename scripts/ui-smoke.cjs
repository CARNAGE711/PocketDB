/* Renderer smoke test over CDP: drives the real Electron UI and checks the new surfaces.
 * Run with: node scripts/ui-smoke.cjs
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const { spawn, execSync } = require('child_process');
const { PocketEngine } = require('../electron/db/engine.cjs');

const repo = path.join(__dirname, '..');
const electron = require('electron');
const PORT = 9333;
const dataDir = path.join(os.tmpdir(), 'pocketdb-ui-' + Date.now());
const userDataDir = dataDir + '-user'; // keep smoke test settings isolated from real app data
const backupTargetDir = dataDir + '-backups'; // off-drive backup target for the smoke run
fs.mkdirSync(backupTargetDir, { recursive: true });
const uri = 'pocketdb:///' + dataDir.replace(/\\/g, '/');

/* A real repo root whose React app lives in a nested client/ folder. This
 * exercises the same layout users hit when they pick the repo root. */
const importDir = path.join(os.tmpdir(), 'pocketdb-ui-react-' + Date.now());
const appDir = path.join(importDir, 'client');
fs.mkdirSync(path.join(appDir, 'src', 'components'), { recursive: true });
fs.mkdirSync(path.join(importDir, 'backend', 'src'), { recursive: true });
fs.writeFileSync(path.join(importDir, 'package.json'), JSON.stringify({
  name: 'ui-smoke-repo',
  private: true,
  scripts: { dev: 'cd client && npm run dev' },
}, null, 2));
fs.writeFileSync(path.join(importDir, 'backend', 'package.json'), JSON.stringify({
  name: 'ui-smoke-api',
  private: true,
  dependencies: { express: '^4.19.2' },
}, null, 2));
fs.writeFileSync(path.join(importDir, 'backend', 'src', 'main.js'), `require('express')();\n`);
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
  name: 'ui-folder-app',
  private: true,
  description: 'UI smoke imported React folder',
  dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
}, null, 2));
fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>UI folder app</title></head><body><div id="app"></div><script type="module" src="/src/main.jsx"></script></body></html>');
fs.writeFileSync(path.join(appDir, 'src', 'main.jsx'), `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '@/App';
import './styles.css';
createRoot(document.getElementById('app')).render(
  <React.StrictMode><App /></React.StrictMode>
);
`);
fs.writeFileSync(path.join(appDir, 'src', 'App.jsx'), `import Badge from './components/Badge';
export default function App() {
  return <main className="folder-shell"><h1>FOLDER_IMPORT_BUILD_OK</h1><Badge /></main>;
}
`);
fs.writeFileSync(path.join(appDir, 'src', 'components', 'Badge.jsx'), `export default function Badge() {
  return <span className="folder-badge">Imported from disk</span>;
}
`);
fs.writeFileSync(path.join(appDir, 'src', 'styles.css'), '.folder-shell{min-height:100vh;padding:24px;background:#0b0f14;color:#e6e9ef;font-family:system-ui}.folder-badge{color:#34d399}');
fs.writeFileSync(path.join(importDir, '.env'), 'MUST_NOT_BE_IMPORTED=1\n');

/* seed the data directory */
const seed = new PocketEngine(dataDir);
if (seed.listDatabases().some((d) => d.name === 'pocketdb-demo')) seed.dropDatabase('pocketdb-demo');
seed.createDatabase('uitest');
seed.createCollection('uitest', 'people');
seed.insertMany('uitest', 'people', [
  { name: 'Ada', active: true, age: 36, team: 'core' },
  { name: 'Grace', active: true, age: 45, team: 'core' },
  { name: 'Linus', active: false, age: 54, team: 'kernel' },
]);
seed.createCollection('uitest', 'orders');
seed.insertMany('uitest', 'orders', [
  { item: 'laptop', total: 1200 },
  { item: 'mouse', total: 25 },
]);
seed.saveView('uitest', {
  name: 'active-people',
  coll: 'people',
  pipeline: [{ $match: { active: true } }, { $project: { _id: 0, name: 1, age: 1 } }],
});

/* kill leftovers */
try { execSync('taskkill /F /IM PocketDB.exe', { stdio: 'ignore' }); } catch { /* none */ }
try { execSync('taskkill /F /IM electron.exe', { stdio: 'ignore' }); } catch { /* none */ }

const child = process.env.POCKETDB_EXE
  ? spawn(process.env.POCKETDB_EXE, [`--remote-debugging-port=${PORT}`], {
    env: { ...process.env, POCKETDB_DATA_DIR: dataDir, POCKETDB_USER_DATA_DIR: userDataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  : spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: repo,
    env: { ...process.env, POCKETDB_DATA_DIR: dataDir, POCKETDB_USER_DATA_DIR: userDataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
let appLog = '';
child.stdout.on('data', (d) => { appLog += d.toString(); });
child.stderr.on('data', (d) => { appLog += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('CDP endpoint never appeared. App log:\n' + appLog);
}

(async () => {
  const page = await target();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP websocket failed'));
  });

  let nextId = 1;
  const pending = new Map();
  const errors = [];
  let previewSession = null;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method === 'Target.attachedToTarget') {
      if (msg.params?.targetInfo?.type === 'iframe') previewSession = msg.params.sessionId;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
    }
  };

  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`timeout: ${method}`));
      }
    }, 10000);
  });

  const evalJs = async (expression, awaitPromise = true) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };

  const waitForEval = async (expression, label, ms = 20000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (await evalJs(expression)) return true;
      await sleep(250);
    }
    throw new Error(`timed out waiting for "${label}"`);
  };

  const bodyText = () => evalJs('document.body.innerText');
  const waitFor = async (needle, label = needle, ms = 8000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      const text = await bodyText();
      if (text.includes(needle)) return text;
      await sleep(200);
    }
    throw new Error(`timed out waiting for "${label}"`);
  };
  const clickAria = (label) => evalJs(`(() => {
    const el = document.querySelector('button[aria-label="${label}"]');
    if (!el) return false;
    el.click();
    return true;
  })()`);
  const clickText = (text) => evalJs(`(() => {
    const el = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  const closeDialog = () => clickText('Close');
  let passed = 0;
  const ok = (name) => { passed++; console.log('ok   ', name); };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

  /* connect (launchpad) — force the seeded directory even if a favorite auto-connected */
  let text = await bodyText();
  if (!text.includes('uitest') && !text.includes('Connect')) {
    // Connected to some other data directory: return to the launchpad.
    await clickAria('Connections');
    await sleep(500);
  }
  await waitFor('Connect', 'launchpad');
  const setUri = await evalJs(`(() => {
    const inp = [...document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('pocketdb://'));
    if (!inp) return 'no-input';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(uri)});
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return inp.value;
  })()`);
  assert.strictEqual(setUri, uri, 'URI input accepted the test path');

  /* Launchpad → Open Web Studio, then return to the launchpad to connect normally. */
  assert.ok(await clickText('Open Web Studio'), 'launchpad Web Studio button');
  text = await waitFor('New web project', 'studio from launchpad', 20000);
  assert.ok(text.includes('New web project'), 'launchpad opened the studio');
  assert.ok(await clickAria('Close Web Studio'), 'studio close button');
  await waitFor('Collections', 'dashboard after studio');
  assert.ok(await clickAria('Connections'), 'connections button');
  await waitFor('Connect', 'launchpad again');
  const setUriAgain = await evalJs(`(() => {
    const inp = [...document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('pocketdb://'));
    if (!inp) return 'no-input';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(uri)});
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return inp.value;
  })()`);
  assert.strictEqual(setUriAgain, uri, 'URI restored after studio round-trip');
  ok('launchpad opens Web Studio and returns cleanly');

  /* Launchpad chrome: workspace rail, offline footer, Ctrl+K palette and settings. */
  const railItems = await evalJs(`(() => {
    const nav = document.querySelector('nav[aria-label="Workspace"]');
    if (!nav) return null;
    return [...nav.querySelectorAll('button')].map((b) => b.textContent.trim());
  })()`);
  assert.ok(Array.isArray(railItems), 'workspace rail present');
  for (const label of ['Connections', 'Web Studio', 'Local Files', 'Settings']) {
    assert.ok(railItems.some((item) => item.includes(label)), `rail item ${label}`);
  }
  assert.ok((await bodyText()).includes('Offline · ndjson · v'), 'offline status footer');
  ok('launchpad shows the workspace rail and offline status footer');

  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await waitForEval(
    `Boolean(document.querySelector('input[placeholder="Type a command or search…"]'))`,
    'launchpad command palette'
  );
  text = await bodyText();
  assert.ok(text.includes('New connection') && text.includes('Open Web Studio'), 'palette lists launchpad actions');
  await evalJs(`(() => {
    const input = document.querySelector('input[placeholder="Type a command or search…"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'settings');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitForEval(
    `(() => {
      const actions = [...document.querySelectorAll('button')]
        .map((b) => b.textContent.trim())
        .filter((t) => t && !t.includes('navigate'));
      return actions.some((t) => t.includes('Workspace settings')) && !actions.some((t) => t.includes('Open Local Files'));
    })()`,
    'palette search filter'
  );
  assert.ok(await evalJs(`(() => {
    const item = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Workspace settings'));
    if (!item) return false;
    item.click();
    return true;
  })()`), 'palette settings action');
  text = await waitFor('AES-256-GCM', 'workspace settings modal');
  assert.ok(text.includes('Workspace settings') && text.includes('NDJSON files') && text.includes('Alt'), 'settings facts and shortcuts');
  assert.ok(await clickAria('Close'), 'settings close button');
  await waitForEval(`!document.body.innerText.includes('AES-256-GCM')`, 'settings modal closed');
  ok('launchpad Ctrl+K palette filters and opens workspace settings');

  const clicked = await clickText('Connect');
  assert.ok(clicked, 'Connect button present');
  try {
    text = await waitFor('uitest', 'database dashboard', 15000);
  } catch (err) {
    console.error('DEBUG body after connect:\n' + (await bodyText()).slice(0, 1200));
    throw err;
  }
  ok('launchpad connects to the seeded data directory');

  try {
    text = await waitFor('Collections', 'dashboard collections', 10000);
  } catch (err) {
    console.error('DEBUG dashboard body:\n' + (await bodyText()).slice(0, 1500));
    throw err;
  }
  assert.ok(text.includes('people'), 'people collection card');
  assert.ok(text.includes('active-people'), 'saved view card on dashboard');
  ok('dashboard lists collections and saved views');

  /* open people */
  const opened = await evalJs(`(() => {
    const card = [...document.querySelectorAll('.group')].find((el) =>
      el.textContent.includes('people') && el.textContent.includes('docs') && el.querySelector('button'));
    if (!card) return 'no-card';
    const open = [...card.querySelectorAll('button')].find((b) => b.textContent.includes('people'));
    if (!open) return 'no-open-button';
    open.click();
    return open.textContent.trim();
  })()`);
  try {
    text = await waitFor('Ada', 'documents rendered');
  } catch (err) {
    console.error('DEBUG opened:', opened);
    console.error('DEBUG body after open:\n' + (await bodyText()).slice(0, 1200));
    throw err;
  }
  assert.ok(text.includes('matched'), 'filter strip present');
  ok('collection opens and renders documents');

  /* open orders through the collection switcher -> creates a tab */
  await evalJs(`document.querySelector('button[title="Switch collection"]')?.click()`);
  await sleep(300);
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('orders'));
    b?.click();
  })()`);
  text = await waitFor('orders', 'orders collection');
  const tabs = await evalJs(`window.localStorage.getItem('pocketdb-open-tabs') || ''`);
  assert.ok(tabs.includes('people') && tabs.includes('orders'), 'both collections persisted as tabs');
  ok('collection tabs persist both open collections');

  /* explain */
  await evalJs(`document.querySelector('button[title="Toggle filter console"]')?.click()`);
  await sleep(300);
  assert.ok(await clickText('Explain'), 'Explain button');
  try {
    text = await waitFor('COLLSCAN', 'explain plan');
  } catch (err) {
    console.error('DEBUG body after explain:\n' + (await bodyText()).slice(-1600));
    throw err;
  }
  assert.ok(text.includes('FULL SCAN') && text.includes('FETCH'), 'plan stages shown');
  ok('explain panel renders a query plan');

  /* schema analyzer */
  assert.ok(await clickAria('Schema analyzer'), 'schema analyzer button');
  text = await waitFor('field distribution', 'schema analyzer');
  assert.ok(text.includes('item') && text.includes('total'), 'orders fields analyzed');
  await closeDialog();
  await sleep(250);
  ok('schema analyzer lists field distribution');

  /* activity */
  assert.ok(await clickAria('Activity feed'), 'activity button');
  text = await waitFor('Live engine events', 'activity feed');
  assert.ok(text.includes('insert') || text.includes('No activity'), 'activity rows/empty state');
  await closeDialog();
  await sleep(250);
  ok('activity feed opens');

  /* trash */
  assert.ok(await clickAria('Trash'), 'trash button');
  text = await waitFor('Deleted documents', 'trash dialog');
  await closeDialog();
  await sleep(250);
  ok('trash dialog opens');

  /* snapshots + schedule */
  assert.ok(await clickAria('Snapshots'), 'snapshots button');
  text = await waitFor('Scheduled snapshots', 'snapshot schedule');
  assert.ok(text.includes('every') && text.includes('keep newest'), 'schedule controls');
  await closeDialog();
  await sleep(250);
  ok('snapshot dialog shows schedule controls');

  /* off-drive backups: status-bar indicator, dialog, Backup now, Test restore, live restore */
  const backupLabel = () => evalJs(`document.querySelector('button[aria-label="Off-drive backups"]')?.textContent.trim() || ''`);
  assert.strictEqual(await backupLabel(), 'Backups off', 'status bar starts with Backups off');
  assert.ok(await clickAria('Off-drive backups'), 'backups status-bar button');
  text = await waitFor('Automatic backups', 'backup dialog');
  assert.ok(text.includes('No backup folder chosen') && text.includes('No backups yet'), 'backup dialog empty state');
  assert.ok(text.includes('Keep hourly') && text.includes('Save settings'), 'retention + save controls');
  assert.ok(await clickText('Close'), 'backup dialog close button');
  await waitForEval(`!document.body.innerText.includes('Automatic backups')`, 'backup dialog closed');
  ok('status-bar indicator shows Backups off and opens the backup dialog');

  const configured = await evalJs(
    `window.pocketdb.call('backup.configure', { targetDir: ${JSON.stringify(backupTargetDir)} }).then((r) => r.data)`
  );
  assert.strictEqual(configured.config.targetDir, backupTargetDir, 'target configured through IPC');
  assert.strictEqual(configured.status.label, 'No backup yet', 'fresh target label');

  assert.ok(await clickAria('Off-drive backups'), 'backups button with a target');
  await waitFor(backupTargetDir, 'configured target shown');
  assert.ok(await clickText('Backup now'), 'backup now button');
  text = await waitFor('Backup created: PocketDB-backup-', 'backup created notice', 20000);
  assert.ok(/PocketDB-backup-\d{8}-\d{6}(-\d+)?\.zip/.test(text), 'archive version listed');
  await waitForEval(
    `(document.querySelector('button[aria-label="Off-drive backups"]')?.textContent.trim() || '').startsWith('Backed up')`,
    'status bar updated after backup'
  );
  const backupFiles = fs.readdirSync(backupTargetDir).filter((n) => /^PocketDB-backup-\d{8}-\d{6}(-\d+)?\.zip$/.test(n));
  assert.strictEqual(backupFiles.length, 1, 'one archive written to the target folder');
  const listedBackups = await evalJs(`window.pocketdb.call('backup.list', {}).then((r) => r.data)`);
  assert.ok(Array.isArray(listedBackups) && listedBackups.length === 1 && listedBackups[0].trigger === 'manual',
    'backup.list reports the archive');
  ok('Backup now writes a verified versioned ZIP and updates the status-bar indicator');

  assert.ok(await clickText('Test restore'), 'test restore button');
  text = await waitFor('Test restore passed', 'test restore result', 20000);
  assert.ok(text.includes('file(s) verified & extracted'), 'test restore reports verified files');
  ok('Test restore verifies the archive without touching live data');

  /* live restore with two-step confirm (Restore -> Sure?), then refresh */
  const restoreClicked = await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Restore');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  assert.ok(restoreClicked, 'per-version Restore button');
  await waitForEval(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sure?')`, 'restore confirm');
  assert.ok(await clickText('Sure?'), 'restore confirm click');
  text = await waitFor('Restored 1 database(s) from backup', 'restore notice', 20000);
  assert.ok(text.includes('Backup restored') && text.includes('data file(s)'), 'restore notice and banner shown');
  assert.ok(await clickText('Close'), 'backup dialog close after restore');
  await waitForEval(`!document.body.innerText.includes('Automatic backups')`, 'backup dialog closed after restore');
  assert.ok(/Backed up/.test(await backupLabel()), 'status bar stays green after restore');
  await waitFor('laptop', 'collection data still renders after restore', 10000);
  ok('Restore archive brings the database back and refreshes the workspace');

  /* saved view: read-only surface */
  await evalJs(`document.querySelector('button[title="Switch collection"]')?.click()`);
  await sleep(300);
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('active-people'));
    b?.click();
  })()`);
  text = await waitFor('view of people', 'read-only view surface');
  const hasInsert = await evalJs(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Insert')`);
  assert.strictEqual(hasInsert, false, 'view hides Insert');
  {
    const started = Date.now();
    while (Date.now() - started < 8000) {
      text = await bodyText();
      if (text.includes('Ada') && text.includes('Grace') && !text.includes('Linus')) break;
      await sleep(200);
    }
  }
  assert.ok(text.includes('Ada') && text.includes('Grace') && !text.includes('Linus'), 'view pipeline results only');
  ok('saved view opens read-only with pipeline results');

  /* ---- Web Studio: open with Alt+8, create a project, build + preview ---- */
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', altKey: true, bubbles: true }))`);
  try {
    text = await waitFor('New web project', 'web studio welcome');
  } catch (err) {
    console.error('DEBUG body after Alt+8:\n' + (await bodyText()).slice(0, 1600));
    throw err;
  }
  assert.ok(text.includes('New web project'), 'studio shell visible');
  assert.ok(text.includes('Open React folder'), 'welcome offers folder import');
  assert.ok(await clickText('New web project'), 'new project CTA');
  await waitFor('Blank app', 'project dialog');
  const projectName = await evalJs(`(() => {
    const modal = document.querySelector('.fixed.inset-0');
    const input = modal && modal.querySelector('input');
    if (!input) return 'no-input';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'UITest App');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  assert.strictEqual(projectName, 'UITest App', 'project name accepted');
  assert.ok(await clickText('Create project'), 'create project button');
  await waitFor('UITest App', 'project opened');
  await waitForEval(
    `Boolean(document.querySelector('iframe[title="Web Studio preview"]')?.src.startsWith('blob:'))`,
    'sandboxed preview iframe'
  );
  await waitForEval(`Boolean(document.querySelector('.monaco-editor'))`, 'Monaco editor');
  text = await bodyText();
  assert.ok(text.includes('main.jsx') && text.includes('App.jsx'), 'explorer lists starter files');
  assert.ok(text.includes('Ready') || text.includes('Bundle'), 'status bar build state');
  ok('Web Studio opens from Alt+8, creates a project and mounts a preview');

  /* New studio chrome: job stepper, auto-run and device controls. */
  text = await bodyText();
  assert.ok(text.includes('Read DB files') && text.includes('Compile TSX / CSS'), 'job stepper stages');
  assert.ok(text.includes('Bundle offline') && text.includes('Mount app'), 'job stepper completes');
  const autoRunState = await evalJs(
    `(() => {
      const b = document.querySelector('button[role="switch"][aria-label="Auto-run after save"]');
      return b ? b.getAttribute('aria-checked') : null;
    })()`
  );
  assert.strictEqual(autoRunState, 'true', 'auto-run enabled by default');
  await evalJs(`document.querySelector('button[aria-label="Tablet viewport"]')?.click()`);
  const deviceWidth = await evalJs(
    `(() => {
      const f = document.querySelector('iframe[title="Web Studio preview"]');
      return f ? f.parentElement.style.width : null;
    })()`
  );
  assert.strictEqual(deviceWidth, '640px', 'tablet viewport width');
  await evalJs(`document.querySelector('button[aria-label="Desktop viewport"]')?.click()`);
  ok('studio chrome shows the job stepper, auto-run and viewport controls');

  /* DB Data tab reads the bound collection through the renderer API. */
  await evalJs(`(() => {
    const tab = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('DB Data'));
    tab?.click();
  })()`);
  await waitFor('records', 'DB data drawer');
  ok('DB Data drawer lists the bound collection');

  /* The preview bridge: window.PocketDB.find() resolves through the studio.
     The sandboxed preview is an out-of-process iframe, auto-attached above. */
  {
    const started = Date.now();
    while (!previewSession && Date.now() - started < 15000) await sleep(250);
  }
  assert.ok(previewSession, 'preview iframe target attached');
  const evalPreview = async (expression, awaitPromise = true) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    }, previewSession);
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };
  {
    const started = Date.now();
    let ready = false;
    while (!ready && Date.now() - started < 10000) {
      try { ready = (await evalPreview('typeof window.PocketDB')) === 'object'; } catch { /* loading */ }
      if (!ready) await sleep(250);
    }
    assert.ok(ready, 'preview frame exposes window.PocketDB');
  }
  const bridgeResult = await evalPreview(
    `window.PocketDB.find('people').then((r) => ({ total: r.total, names: r.documents.map((d) => d.name).sort() }))`
  );
  assert.strictEqual(bridgeResult.total, 3, 'SDK find returns all people');
  assert.deepStrictEqual(bridgeResult.names, ['Ada', 'Grace', 'Linus'], 'SDK find returns real rows');
  const writeAttempt = await evalPreview(
    `window.PocketDB.insert({ name: 'Blocked' }).then(() => 'allowed').catch((e) => 'blocked: ' + e.message)`
  );
  assert.ok(String(writeAttempt).startsWith('blocked:'), 'writes are blocked by default');
  ok('preview bridge reads PocketDB data and blocks writes by default');

  /* Preview console capture (the runtime shim forwards console.* to the studio). */
  await evalPreview(`console.log('hello from the preview')`, false);
  await evalJs(`(() => {
    const tab = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Console'));
    tab?.click();
  })()`);
  text = await waitFor('hello from the preview', 'preview console output');
  const consoleTabActive = await evalJs(`(() => {
    const tab = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Console'));
    return tab ? tab.className.includes('text-slate-100') : false;
  })()`);
  assert.ok(consoleTabActive, 'console panel active');
  ok('preview console messages reach the studio');

  /* Header view modes: code-only, preview-only and split. */
  const clickTitle = (title) => evalJs(`document.querySelector('button[title="${title}"]')?.click()`);
  const paneVisible = (selector) => evalJs(
    `(() => {
      const el = document.querySelector('${selector}');
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })()`
  );
  assert.ok(await evalJs(`Boolean(document.querySelector('button[title="Editor only"]'))`), 'view mode segmented control');
  await clickTitle('Editor only');
  await waitForEval(
    `(() => {
      const editor = document.querySelector('[data-editor-pane]');
      const preview = document.querySelector('[data-preview-pane]');
      return Boolean(editor && editor.getBoundingClientRect().width > 0 && preview && preview.getBoundingClientRect().width === 0);
    })()`,
    'code-only view'
  );
  await clickTitle('Preview only');
  await waitForEval(
    `(() => {
      const editor = document.querySelector('[data-editor-pane]');
      const preview = document.querySelector('[data-preview-pane]');
      return Boolean(editor && editor.getBoundingClientRect().width === 0 && preview && preview.getBoundingClientRect().width > 0);
    })()`,
    'preview-only view'
  );
  await clickTitle('Editor and preview');
  await waitForEval(
    `(() => {
      const editor = document.querySelector('[data-editor-pane]');
      const preview = document.querySelector('[data-preview-pane]');
      return Boolean(editor && editor.getBoundingClientRect().width > 0 && preview && preview.getBoundingClientRect().width > 0);
    })()`,
    'split view'
  );
  assert.ok(await evalJs(`Boolean(document.querySelector('.monaco-editor'))`), 'editor retained across view modes');
  assert.ok(await paneVisible('[data-preview-pane]'), 'preview visible in split');
  ok('header switches between split, code and preview views');

  /* Close from the header, then reopen from the navbar. */
  assert.ok(await clickAria('Close Web Studio'), 'close studio button');
  await waitFor('view of people', 'back to collection surface');
  assert.ok(await clickAria('Open Web Studio'), 'navbar Web Studio launcher');
  await waitFor('UITest App', 'studio reopened from navbar');
  await waitForEval(
    `Boolean(document.querySelector('iframe[title="Web Studio preview"]')?.src.startsWith('blob:'))`,
    'preview after navbar reopen'
  );
  ok('studio closes cleanly and reopens from the navbar');

  /* ---- Open a real React folder through the IPC folder-import path ---- */
  const importResult = await evalJs(
    `window.pocketdb.call('web.project.importFolder', { db: 'uitest', path: ${JSON.stringify(importDir)} }).then((r) => r)`
  );
  assert.ok(importResult && importResult.ok, `folder import IPC: ${JSON.stringify(importResult)}`);
  assert.strictEqual(importResult.data.canceled, false, 'folder import was not canceled');
  assert.strictEqual(importResult.data.project.name, 'ui-folder-app', 'folder project name');
  assert.ok(importResult.data.stats.files >= 5, 'folder files imported');
  assert.strictEqual(
    importResult.data.project.sourcePath.toLowerCase(),
    importDir.toLowerCase(),
    'repository source path recorded'
  );
  assert.strictEqual(importResult.data.project.appRoot, 'client', 'nested app subfolder recorded');
  assert.strictEqual(
    importResult.data.project.entryPoint,
    'client/src/main.jsx',
    'entry point is repository-relative'
  );
  assert.ok(
    importResult.data.project.files.some((file) => file.path === 'backend/src/main.js'),
    'backend files imported'
  );
  assert.ok(
    (importResult.data.warnings || []).some((warning) => warning.includes('client')),
    'nested app location reported'
  );
  ok('IPC imports a repo root with backend files and opens the nested React app');

  /* Remount Web Studio so the projects list reloads, then auto-open the newest project. */
  assert.ok(await clickAria('Close Web Studio'), 'close studio before folder reopen');
  await waitFor('view of people', 'back to collection surface before folder reopen');
  assert.ok(await clickAria('Open Web Studio'), 'reopen studio for folder project');
  text = await waitFor('ui-folder-app', 'imported folder project opened', 20000);
  assert.ok(text.includes('index.html') || text.includes('main.jsx'), 'imported file tree visible');
  await waitForEval(
    `Boolean(document.querySelector('iframe[title="Web Studio preview"]')?.src.startsWith('blob:'))`,
    'imported folder preview'
  );
  {
    const started = Date.now();
    let rendered = false;
    while (!rendered && Date.now() - started < 15000) {
      try {
        rendered = await evalPreview(`document.body.innerText.includes('FOLDER_IMPORT_BUILD_OK')`);
      } catch { /* iframe still loading */ }
      if (!rendered) await sleep(250);
    }
    assert.ok(rendered, 'imported folder preview renders its React app');
  }
  ok('imported React folder builds and mounts with @/ aliases');

  /* ---- Integrated terminal: real command in the imported folder ---- */
  await evalJs(`document.querySelector('[data-drawer-tab="terminal"]')?.click()`);
  await waitForEval(`Boolean(document.querySelector('[data-testid="terminal-input"]'))`, 'terminal input');
  const termCwd = await evalJs(`document.querySelector('[data-testid="terminal-cwd"]')?.textContent || ''`);
  assert.ok(
    termCwd.toLowerCase().includes(path.basename(importDir).toLowerCase()),
    `terminal cwd should be the imported folder (got "${termCwd}")`
  );
  const termCommand = `node -e "console.log('POCKETDB_TERM_'+'UI_OK')"`;
  const typedCommand = await evalJs(`(() => {
    const input = document.querySelector('[data-testid="terminal-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(termCommand)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  assert.strictEqual(typedCommand, termCommand, 'terminal input accepted the command');
  await evalJs(`document.querySelector('[data-testid="terminal-run"]')?.click()`);
  text = await waitFor('POCKETDB_TERM_UI_OK', 'terminal command output', 25000);
  assert.ok(text.includes('POCKETDB_TERM_UI_OK'), 'terminal streams stdout');
  ok('integrated terminal runs commands in the imported project folder');

  /* The projects dialog exposes both import paths. */
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Projects');
    b?.click();
  })()`);
  text = await waitFor('Open React folder', 'projects dialog folder action');
  assert.ok(text.includes('ui-folder-app'), 'imported folder listed in project manager');
  assert.ok(text.includes(importDir) || text.includes(path.basename(importDir)), 'project manager shows the source folder');
  await clickAria('Close dialog');
  ok('project manager distinguishes folder imports from JSON imports');

  /* IPC-level checks for schedule + MCP config */
  const sched = await evalJs(`window.pocketdb.call('snapshots.scheduleGet', {}).then((r) => r.data)`);
  assert.ok(sched && sched.intervalMinutes >= 1, 'schedule defaults');
  const mcp = await evalJs(`window.pocketdb.call('mcp.info', {}).then((r) => r.data)`);
  assert.ok(mcp.script.endsWith('mcp-server.cjs') && mcp.config.mcpServers.pocketdb, 'mcp config');
  ok('IPC: snapshot schedule + MCP info respond');

  /* no runtime errors */
  await sleep(500);
  const realErrors = errors.filter((e) => e && !/Autofill|DevTools|Electron Security Warning/i.test(e));
  if (realErrors.length) {
    console.log('\nRENDERER ERRORS:\n' + realErrors.join('\n---\n'));
    throw new Error(`${realErrors.length} renderer error(s)`);
  }
  ok('no renderer exceptions or console errors');

  console.log(`\nALL ${passed} UI SMOKE CHECKS PASSED`);
  ws.close();
  child.kill();
  try { execSync('taskkill /F /IM electron.exe', { stdio: 'ignore' }); } catch { /* gone */ }
  try { execSync('taskkill /F /IM PocketDB.exe', { stdio: 'ignore' }); } catch { /* gone */ }
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(backupTargetDir, { recursive: true, force: true });
  fs.rmSync(importDir, { recursive: true, force: true });
  process.exit(0);
})().catch(async (err) => {
  console.error('\nUI SMOKE FAILED:', err.message);
  console.error('--- app log tail ---');
  console.error(appLog.split(/\r?\n/).slice(-30).join('\n'));
  try { child.kill(); } catch { /* ignore */ }
  try { execSync('taskkill /F /IM electron.exe', { stdio: 'ignore' }); } catch { /* ignore */ }
  try { execSync('taskkill /F /IM PocketDB.exe', { stdio: 'ignore' }); } catch { /* ignore */ }
  fs.rmSync(importDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(backupTargetDir, { recursive: true, force: true });
  process.exit(1);
});
