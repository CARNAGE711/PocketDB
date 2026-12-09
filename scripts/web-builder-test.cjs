/* Offline web-studio builder test (run with: node scripts/web-builder-test.cjs) */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PocketEngine } = require('../electron/db/engine.cjs');
const { buildWebProject, unpackAsarPath, ensureEsbuildBinaryPath } = require('../electron/db/web-builder.cjs');

const dir = path.join(os.tmpdir(), 'pocketdb-webbuilder-' + Date.now());
const engine = new PocketEngine(dir);
engine.createDatabase('ws');

let passed = 0;
const ok = (name, cond, detail) => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('ok  ', name);
};

const build = async (projectId) => {
  const project = engine.getWebProject('ws', projectId);
  const files = engine.storage
    .readDocuments('ws', engine.webProjectsCollection('ws'))
    .filter((f) => f.projectId === projectId);
  return buildWebProject({ project: { ...project, __db: 'ws' }, files });
};

(async () => {
  /* ---- blank template builds and inlines everything ---- */
  const blank = engine.createWebProject('ws', {
    name: 'Blank app',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  const blankResult = await build(blank.id);
  ok('blank template builds', blankResult.ok, JSON.stringify(blankResult.errors));
  ok('preview has React runtime', blankResult.html.includes('react.development.js') || blankResult.html.includes('window.React'));
  ok('preview has root element', blankResult.html.includes('<div id="root"></div>'));
  ok('preview has sandbox CSP', blankResult.html.includes("default-src 'none'"));
  ok('preview has console bridge', blankResult.html.includes('pocketdb-preview'));
  ok('preview has data bridge', blankResult.html.includes('window.PocketDB'));
  ok('preview has compiled JSX', blankResult.html.includes('createElement'));
  ok('pipeline has 5 steps', blankResult.steps.length === 5, JSON.stringify(blankResult.steps.map((s) => s.stage)));
  ok('all pipeline steps ok', blankResult.steps.every((s) => s.status === 'ok'));
  ok('build reports module count', blankResult.details.modules >= 3, String(blankResult.details.modules));
  ok('build duration recorded', blankResult.durationMs >= 0);

  /* ---- dashboard template uses the PocketDB SDK ---- */
  const dash = engine.createWebProject('ws', {
    name: 'Dashboard app',
    template: 'dashboard',
    entryPoint: 'src/main.jsx',
    dataCollection: 'people',
    allowWrites: true,
  });
  const dashResult = await build(dash.id);
  ok('dashboard template builds', dashResult.ok, JSON.stringify(dashResult.errors));
  ok('dashboard uses PocketDB bridge', dashResult.html.includes('window.PocketDB.find'));
  ok('dashboard carries collection setting', dashResult.html.includes('"collection":"people"'));
  ok('dashboard carries write flag', dashResult.html.includes('"allowWrites":true'));

  /* ---- playground template builds ---- */
  const play = engine.createWebProject('ws', {
    name: 'Playground',
    template: 'playground',
    entryPoint: 'src/main.jsx',
  });
  const playResult = await build(play.id);
  ok('playground template builds', playResult.ok, JSON.stringify(playResult.errors));
  ok('playground styles included', playResult.details.cssBytes > 500, String(playResult.details.cssBytes));

  /* ---- relative + extensionless + index imports resolve ---- */
  const imports = engine.createWebProject('ws', {
    name: 'Imports',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', imports.id, 'src/main.jsx',
    "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from './App';\nReactDOM.createRoot(document.getElementById('root')).render(<App />);\n", 'jsx');
  engine.writeWebProjectFile('ws', imports.id, 'src/App.jsx',
    "import React from 'react';\nimport Card from './components/Card';\nimport './styles.css';\nexport default function App() { return <Card />; }\n", 'jsx');
  engine.writeWebProjectFile('ws', imports.id, 'src/components/Card/index.jsx',
    "import React from 'react';\nexport default function Card() { return <section className=\"card\">Card</section>; }\n", 'jsx');
  engine.writeWebProjectFile('ws', imports.id, 'src/styles.css', '.card { color: teal; }\n', 'css');
  const importResult = await build(imports.id);
  ok('extensionless + directory imports resolve', importResult.ok, JSON.stringify(importResult.errors));
  ok('imported CSS is included', /\.card\s*\{[^}]*color:\s*teal/.test(importResult.html));

  /* ---- circular imports do not crash the bundler ---- */
  const circular = engine.createWebProject('ws', {
    name: 'Circular',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', circular.id, 'src/main.jsx',
    "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport { a } from './a.js';\nReactDOM.createRoot(document.getElementById('root')).render(<pre>{a()}</pre>);\n", 'jsx');
  engine.writeWebProjectFile('ws', circular.id, 'src/a.js', "import { b } from './b.js';\nexport function a() { return 'a' + b(); }\n", 'js');
  engine.writeWebProjectFile('ws', circular.id, 'src/b.js', "import { a } from './a.js';\nexport function b() { return 'b'; }\n", 'js');
  const circleResult = await build(circular.id);
  ok('circular imports bundle', circleResult.ok, JSON.stringify(circleResult.errors));

  /* ---- missing import produces a clear problem ---- */
  const missing = engine.createWebProject('ws', {
    name: 'Missing import',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', missing.id, 'src/main.jsx',
    "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport Nope from './Nope.jsx';\nReactDOM.createRoot(document.getElementById('root')).render(<Nope />);\n", 'jsx');
  const missingResult = await build(missing.id);
  ok('missing import fails build', !missingResult.ok);
  ok('missing import names the file', missingResult.errors.some((e) => /Nope\.jsx/.test(e.text) && /src\/main\.jsx/.test(e.file || '')));

  /* ---- syntax error is caught in transpile ---- */
  const broken = engine.createWebProject('ws', {
    name: 'Broken JSX',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', broken.id, 'src/App.jsx',
    "export default function App() { return <div><span></div>; }\n", 'jsx');
  engine.writeWebProjectFile('ws', broken.id, 'src/main.jsx',
    "import React from 'react';\nimport App from './App.jsx';\n", 'jsx');
  const brokenResult = await build(broken.id);
  ok('syntax error fails build', !brokenResult.ok);
  ok('syntax error has file + line', brokenResult.errors.some((e) => e.stage === 'transpile' && e.file && e.line));

  /* ---- unsupported packages fail clearly ---- */
  const pkg = engine.createWebProject('ws', {
    name: 'Bare package',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', pkg.id, 'src/main.jsx',
    "import React from 'react';\nimport lodash from 'lodash';\nexport default function App() { return <div>{lodash}</div>; }\n", 'jsx');
  const pkgResult = await build(pkg.id);
  ok('unsupported package fails', !pkgResult.ok);
  ok('unsupported package explains offline rule', pkgResult.errors.some((e) => /not available offline/.test(e.text)));

  /* ---- remote imports are rejected ---- */
  const remote = engine.createWebProject('ws', {
    name: 'Remote import',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.writeWebProjectFile('ws', remote.id, 'src/main.jsx',
    "import React from 'react';\nimport thing from 'https://cdn.example.com/thing.js';\nexport default function App() { return <div>{thing}</div>; }\n", 'jsx');
  const remoteResult = await build(remote.id);
  ok('remote import fails', !remoteResult.ok);
  ok('remote import explains offline rule', remoteResult.errors.some((e) => /offline/i.test(e.text)));

  /* ---- missing entry point ---- */
  const noEntry = engine.createWebProject('ws', {
    name: 'No entry',
    template: 'blank',
    entryPoint: 'src/main.jsx',
  });
  engine.deleteWebProjectFile('ws', noEntry.id, 'src/main.jsx');
  const noEntryResult = await build(noEntry.id);
  ok('missing entry fails', !noEntryResult.ok);
  ok('missing entry names the path', noEntryResult.errors.some((e) => /Entry point/.test(e.text)));

  /* ---- packaged app: esbuild binary resolves from app.asar.unpacked ---- */
  {
    const inside = path.join('C:\\Program Files\\PocketDB', 'resources', 'app.asar', 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');
    const outside = path.join('C:\\Program Files\\PocketDB', 'resources', 'app.asar.unpacked', 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');
    ok('asar binary maps to app.asar.unpacked', unpackAsarPath(inside) === outside);
    const notPacked = path.join('C:\\repo', 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');
    ok('unpacked path is left untouched', unpackAsarPath(notPacked) === notPacked);
    delete process.env.ESBUILD_BINARY_PATH;
    ensureEsbuildBinaryPath();
    ok('esbuild executable is discovered', Boolean(process.env.ESBUILD_BINARY_PATH && fs.existsSync(process.env.ESBUILD_BINARY_PATH)));
  }

  console.log(`\nALL ${passed} WEB BUILDER TESTS PASSED`);
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((err) => {
  console.error(err);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(1);
});
