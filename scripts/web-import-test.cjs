/* React folder import + local-node_modules bundling test
 * Run with: node scripts/web-import-test.cjs
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PocketEngine } = require('../electron/db/engine.cjs');
const { scanReactProjectFolder } = require('../electron/db/web-import.cjs');
const { buildWebProject } = require('../electron/db/web-builder.cjs');

const tmp = path.join(os.tmpdir(), 'pocketdb-webimport-' + Date.now());
let passed = 0;
const ok = (name, cond, detail) => {
  assert.ok(cond, `${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('ok  ', name);
};

function write(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function makeSample(root) {
  write(root, 'package.json', JSON.stringify({
    name: 'imported-react-app',
    description: 'A real Vite-style project',
    dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
    scripts: { dev: 'vite' },
  }, null, 2));
  write(root, 'tsconfig.json', `{
  // Path aliases are common in Vite/CRA projects.
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "@ui/*": ["src/components/*"],
    },
  },
}
`);
  write(root, 'index.html', '<!doctype html><html><body><div id="app"></div><script type="module" src="/src/main.jsx"></script></body></html>');
  write(root, 'src/main.jsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
createRoot(document.getElementById('app')).render(
  <React.StrictMode><App /></React.StrictMode>
);
`);
  write(root, 'src/App.jsx', `import Card from '@/components/Card';
import Extra from '@ui/Extra';
import Legacy from './CraLegacy.js';
import publicLogo from '/tiny.png';
export default function App() {
  return (
    <main className="shell">
      <h1>Imported app</h1>
      <Card /><Extra /><Legacy />
      <img src={publicLogo} alt="public asset" />
    </main>
  );
}
`);
  write(root, 'src/components/Card.jsx', `import logo from '../logo.svg';
export default function Card() {
  return <section className="card"><img src={logo} alt="logo" />Imported card</section>;
}
`);
  write(root, 'src/components/Extra.jsx', `export default function Extra() {
  return <em>tsconfig alias</em>;
}
`);
  // CRA-era projects often keep JSX inside a plain .js file.
  write(root, 'src/CraLegacy.js', `export default function Legacy() {
  return <strong>CRA_JS_JSX_OK</strong>;
}
`);
  write(root, 'public/tiny.png', Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  ));
  write(root, 'src/styles.css', '.shell{color:#e6e9ef;}.card{border:1px solid #10b981;}');
  write(root, 'src/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  write(root, '.env', 'POCKETDB_SECRET=do-not-import\n');
  write(root, 'node_modules/ignored-package/index.js', 'throw new Error("must not be imported");\n');
  write(root, 'package-lock.json', '{ "lockfileVersion": 3 }\n');
}

function makeWrapperSample(root) {
  write(root, 'package.json', JSON.stringify({ name: 'component-only', dependencies: { react: '^18.3.1' } }, null, 2));
  write(root, 'src/App.jsx', `export default function App() {
  return <div className="only-app">Component only project</div>;
}
`);
  write(root, 'src/app.css', '.only-app{font-weight:600;}');
}

function makeNestedRepoSample(root) {
  write(root, 'package.json', JSON.stringify({
    name: 'semester-project',
    private: true,
    scripts: { dev: 'concurrently "cd backend && npm run dev" "cd client && npm run dev"' },
    devDependencies: { concurrently: '^9.1.2' },
  }, null, 2));
  write(root, 'README.md', '# semester project\n');
  write(root, 'backend/package.json', JSON.stringify({
    name: 'api',
    dependencies: { express: '^4.19.2' },
  }, null, 2));
  write(root, 'backend/src/main.js', `const express = require('express');\nconst BACKEND_ONLY_MARKER = 'BACKEND_SHOULD_NOT_BUNDLE';\nmodule.exports = { express, BACKEND_ONLY_MARKER };\n`);
  write(root, 'client/package.json', JSON.stringify({
    name: 'nested-store',
    private: true,
    dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
  }, null, 2));
  write(root, 'client/tsconfig.json', `{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": { "@ui/*": ["src/components/*"] },
  },
}
`);
  write(root, 'client/index.html', '<!doctype html><div id="root"></div><script type="module" src="/src/main.jsx"></script>');
  write(root, 'client/src/main.jsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
createRoot(document.getElementById('root')).render(<App />);
`);
  write(root, 'client/src/App.jsx', `import Badge from '@/components/Badge';
import Extra from '@ui/Extra';
import { marker } from 'nested-lib';
export default function App() {
  return <div><h1>NESTED_REPO_APP_OK</h1><Badge /><Extra /><em>{marker}</em></div>;
}
`);
  write(root, 'client/src/components/Badge.jsx', `export default function Badge() {
  return <span>NESTED_ALIAS_OK</span>;
}
`);
  write(root, 'client/src/components/Extra.jsx', `export default function Extra() {
  return <span>NESTED_TSCONFIG_ALIAS_OK</span>;
}
`);
  write(root, 'client/node_modules/nested-lib/package.json', JSON.stringify({
    name: 'nested-lib',
    version: '1.0.0',
    main: 'index.js',
  }, null, 2));
  write(root, 'client/node_modules/nested-lib/index.js', `export const marker = 'NESTED_LIB_OK';\n`);
  write(root, 'client/src/styles.css', '.nested{color:#14b8a6;}');
}

function makeDiskDepsSample(root) {
  write(root, 'package.json', JSON.stringify({
    name: 'disk-deps',
    dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1', 'demo-lib': '1.0.0' },
  }, null, 2));
  write(root, 'src/main.jsx', `import React from 'react';
import { createRoot } from 'react-dom/client';
import { answer } from 'demo-lib';
const root = document.getElementById('root');
createRoot(root).render(<pre data-answer={answer}>DISK_DEPS_OK</pre>);
`);
  /* Minimal local packages: enough for esbuild to resolve and bundle. */
  write(root, 'node_modules/react/package.json', JSON.stringify({ name: 'react', version: '18.3.1', main: 'index.js' }));
  write(root, 'node_modules/react/index.js', `const React = { createElement: () => null, StrictMode: 'strict' };
export default React;
export const createElement = React.createElement;
export const StrictMode = React.StrictMode;
`);
  write(root, 'node_modules/react/jsx-runtime.js', `export const Fragment = 'fragment';
export const jsx = () => null;
export const jsxs = () => null;
`);
  write(root, 'node_modules/react-dom/package.json', JSON.stringify({ name: 'react-dom', version: '18.3.1', main: 'index.js' }));
  write(root, 'node_modules/react-dom/index.js', 'export default {};\n');
  write(root, 'node_modules/react-dom/client.js', `export const createRoot = () => ({ render() {} });
export default { createRoot };
`);
  write(root, 'node_modules/demo-lib/package.json', JSON.stringify({ name: 'demo-lib', version: '1.0.0', main: 'index.js' }));
  write(root, 'node_modules/demo-lib/index.js', `export const answer = 42;
export const marker = 'DEMO_LIB_FROM_NODE_MODULES';
`);
}

function importIntoEngine(engine, db, scan) {
  const project = engine.createWebProject(db, {
    name: scan.name,
    description: scan.description,
    template: 'imported',
    entryPoint: scan.entryPoint,
    sourcePath: scan.sourcePath,
    appRoot: scan.appRoot,
    mountId: scan.mountId,
  });
  engine.replaceWebProjectFiles(db, project.id, scan.files);
  return engine.getWebProject(db, project.id);
}

function build(engine, db, projectId) {
  const project = engine.getWebProject(db, projectId);
  const files = engine.storage
    .readDocuments(db, engine.webProjectsCollection(db))
    .filter((file) => file.projectId === projectId);
  return buildWebProject({ project: { ...project, __db: db }, files });
}

(async () => {
  fs.mkdirSync(tmp, { recursive: true });
  const engine = new PocketEngine(path.join(tmp, 'data'));
  engine.createDatabase('imp');

  /* ---- full Vite-style folder ---- */
  const sample = path.join(tmp, 'sample');
  makeSample(sample);
  const scan = scanReactProjectFolder(sample);
  ok('folder scan finds a project name', scan.name === 'imported-react-app', scan.name);
  ok('entry point comes from index.html', scan.entryPoint === 'src/main.jsx', scan.entryPoint);
  ok('mount id comes from the entry source', scan.mountId === 'app', scan.mountId);
  ok('source path is recorded', scan.sourcePath === path.resolve(sample));
  ok('source and assets were imported', scan.files.some((f) => f.path === 'src/components/Card.jsx') && scan.files.some((f) => f.path === 'src/logo.svg'));
  ok('node_modules was ignored', !scan.files.some((f) => f.path.startsWith('node_modules/')));
  ok('binary assets stay on disk', !scan.files.some((f) => f.path === 'public/tiny.png'));
  ok('.env and lockfiles were ignored', !scan.files.some((f) => f.path === '.env' || f.path === 'package-lock.json'));
  ok('scan reports file stats', scan.stats.files >= 6 && scan.stats.bytes > 0, JSON.stringify(scan.stats));

  const imported = importIntoEngine(engine, 'imp', scan);
  ok('imported project keeps sourcePath', imported.sourcePath === path.resolve(sample));
  ok('imported project keeps mountId', imported.mountId === 'app');
  ok('imported project files persisted', imported.files.length === scan.files.length);

  const built = await build(engine, 'imp', imported.id);
  ok('imported folder builds', built.ok, JSON.stringify(built.errors));
  ok('alias @/ resolves', /Imported card/.test(built.html));
  ok('tsconfig path alias resolves', built.html.includes('tsconfig alias'));
  ok('JSX inside .js compiles', built.html.includes('CRA_JS_JSX_OK'));
  ok('public binary assets load from disk', built.html.includes('data:image/png;base64'));
  ok('imported CSS is included', /\.shell\s*\{[^}]*color:\s*#e6e9ef/.test(built.html));
  ok('mount id is used in the preview', built.html.includes('<div id="app"></div>'));
  ok('SVG import is inlined', built.html.includes('data:image/svg+xml'));
  ok('virtual React runtime is used without node_modules', built.details.runtime === 'bundled React');

  /* ---- repo root with the React app nested one level down ---- */
  const nestedRepo = path.join(tmp, 'nested-repo');
  makeNestedRepoSample(nestedRepo);
  const nestedScan = scanReactProjectFolder(nestedRepo);
  const nestedRepoAbs = path.resolve(nestedRepo);
  ok('repo root finds a nested React app', nestedScan.name === 'nested-store', nestedScan.name);
  ok('repo import keeps the repository root', nestedScan.sourcePath === nestedRepoAbs, nestedScan.sourcePath);
  ok('repo import records the app subfolder', nestedScan.appRoot === 'client', nestedScan.appRoot);
  ok('nested entry point is repository-relative', nestedScan.entryPoint === 'client/src/main.jsx', nestedScan.entryPoint);
  ok('nested import warns which folder was used', nestedScan.warnings.some((w) => w.includes('client')));
  ok('nested import includes the backend files', nestedScan.files.some((f) => f.path === 'backend/src/main.js'));
  ok('nested app keeps source paths repository-relative', nestedScan.files.some((f) => f.path === 'client/src/App.jsx'));
  const nestedProject = importIntoEngine(engine, 'imp', nestedScan);
  ok('imported repo keeps appRoot', nestedProject.appRoot === 'client', nestedProject.appRoot);
  const nestedBuild = await build(engine, 'imp', nestedProject.id);
  ok('nested repo app builds', nestedBuild.ok, JSON.stringify(nestedBuild.errors));
  ok('nested repo app renders', nestedBuild.html.includes('NESTED_REPO_APP_OK'));
  ok('nested app @/ alias resolves inside the app', nestedBuild.html.includes('NESTED_ALIAS_OK'));
  ok('nested app tsconfig alias uses the app base', nestedBuild.html.includes('NESTED_TSCONFIG_ALIAS_OK'));
  ok('nested app resolves its own node_modules', nestedBuild.html.includes('NESTED_LIB_OK'));
  ok('nested build does not bundle the backend', !nestedBuild.html.includes('BACKEND_SHOULD_NOT_BUNDLE'));

  /* ---- component-only folder gets a generated mount wrapper ---- */
  const wrapperDir = path.join(tmp, 'wrapper');
  makeWrapperSample(wrapperDir);
  const wrapperScan = scanReactProjectFolder(wrapperDir);
  ok('component-only folder generates a wrapper', wrapperScan.entryPoint === '.pocketdb/entry.jsx', wrapperScan.entryPoint);
  ok('wrapper is in the file tree', wrapperScan.files.some((f) => f.path === '.pocketdb/entry.jsx'));
  const wrapperProject = importIntoEngine(engine, 'imp', wrapperScan);
  const wrapperBuild = await build(engine, 'imp', wrapperProject.id);
  ok('component-only folder builds', wrapperBuild.ok, JSON.stringify(wrapperBuild.errors));
  ok('wrapper renders the default export', /Component only project/.test(wrapperBuild.html));

  /* ---- local node_modules is bundled from disk, offline ---- */
  const diskDir = path.join(tmp, 'disk-deps');
  makeDiskDepsSample(diskDir);
  const diskScan = scanReactProjectFolder(diskDir);
  const diskProject = importIntoEngine(engine, 'imp', diskScan);
  const diskBuild = await build(engine, 'imp', diskProject.id);
  ok('project-local node_modules builds', diskBuild.ok, JSON.stringify(diskBuild.errors));
  ok('disk package code is bundled', diskBuild.html.includes('DISK_DEPS_OK'));
  ok('disk React runtime is used', diskBuild.details.runtime === 'project node_modules');
  ok('preview does not inject the UMD runtime', !diskBuild.html.includes('react.development.js'));

  /* ---- a folder with no source files fails clearly ---- */
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  write(empty, 'README.md', '# no react here\n');
  assert.throws(() => scanReactProjectFolder(empty), /No React source files|No React entry point/);
  ok('empty folder is rejected with a clear message', true);

  console.log(`\nALL ${passed} WEB IMPORT TESTS PASSED`);
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((err) => {
  console.error(err);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
