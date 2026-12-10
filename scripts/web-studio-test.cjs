/* Web Studio feature test (run with: node scripts/web-studio-test.cjs) */
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const { PocketEngine } = require('../electron/db/engine.cjs');

const dir = path.join(os.tmpdir(), 'pocketdb-webstudio-' + Date.now());
const e = new PocketEngine(dir);
let passed = 0;
const ok = (name, cond) => {
  assert.ok(cond, name);
  passed++;
  console.log('ok  ', name);
};

e.createDatabase('webstudio');

/* ---- project CRUD ---- */
const p1 = e.createWebProject('webstudio', {
  name: 'My App',
  description: 'A test React app',
  template: 'blank',
  entryPoint: 'src/App.jsx',
});
ok('project created with id', typeof p1.id === 'string' && p1.id.length > 0);
ok('project has name', p1.name === 'My App');
ok('project has timestamps', typeof p1.createdAt === 'string' && typeof p1.updatedAt === 'string');

const list = e.listWebProjects('webstudio');
ok('project appears in list', list.length === 1 && list[0].id === p1.id);

/* ---- file operations ---- */
const f1 = e.writeWebProjectFile('webstudio', p1.id, 'src/App.jsx',
  'import React from "react";\nexport default function App() { return <h1>Hi</h1>; }\n',
  'jsx');
ok('file written', f1.path === 'src/App.jsx' && f1.content.includes('<h1>Hi</h1>'));

const f2 = e.writeWebProjectFile('webstudio', p1.id, 'src/main.jsx',
  'import React from "react";\nimport ReactDOM from "react-dom/client";\nimport App from "./App.jsx";\nReactDOM.createRoot(document.getElementById("root")).render(<App />);\n',
  'jsx');
ok('second file written', f2.path === 'src/main.jsx');

const read = e.readWebProjectFile('webstudio', p1.id, 'src/App.jsx');
ok('file read back', read.content.includes('<h1>Hi</h1>') && read.type === 'jsx');

/* ---- update project ---- */
const updated = e.updateWebProject('webstudio', p1.id, { name: 'My App v2', description: 'updated' });
ok('project updated', updated.name === 'My App v2' && updated.description === 'updated');
ok('updatedAt changed', updated.updatedAt !== p1.updatedAt);

/* ---- get project with files ---- */
const proj = e.getWebProject('webstudio', p1.id);
ok('getProject returns files', proj.files.length === 5);
ok('getProject has metadata', proj.name === 'My App v2');

/* ---- rename file ---- */
const renamed = e.renameWebProjectFile('webstudio', p1.id, 'src/App.jsx', 'src/AppNew.jsx');
ok('file renamed', renamed.path === 'src/AppNew.jsx');
const readRenamed = e.readWebProjectFile('webstudio', p1.id, 'src/AppNew.jsx');
ok('renamed file readable', readRenamed.content.includes('<h1>Hi</h1>'));
const readOld = e.readWebProjectFile('webstudio', p1.id, 'src/App.jsx');
ok('old path gone', readOld === null);

/* ---- delete file ---- */
e.deleteWebProjectFile('webstudio', p1.id, 'src/main.jsx');
ok('file deleted', e.readWebProjectFile('webstudio', p1.id, 'src/main.jsx') === null);
ok('remaining file count', e.getWebProject('webstudio', p1.id).files.length === 4);

/* ---- duplicate project ---- */
const dup = e.duplicateWebProject('webstudio', p1.id, 'My App Copy');
ok('project duplicated', dup.id !== p1.id && dup.name === 'My App Copy');
const dupFiles = e.getWebProject('webstudio', dup.id).files;
ok('duplicate has files', dupFiles.length === 4 && dupFiles.some((f) => f.content.includes('<h1>Hi</h1>')));

/* ---- build logs ---- */
e.addWebBuildLog('webstudio', p1.id, { stage: 'bundle', status: 'ok', output: 'bundled 1 file', durationMs: 150 });
e.addWebBuildLog('webstudio', p1.id, { stage: 'finish', status: 'ok', output: 'done', durationMs: 200 });
const logs = e.listWebBuildLogs('webstudio', p1.id);
ok('build logs recorded', logs.length === 2);
ok('logs sorted newest first', logs[0].stage === 'finish');

/* ---- delete project ---- */
e.deleteWebProject('webstudio', p1.id);
ok('project deleted', e.listWebProjects('webstudio').length === 1); // dup still exists
ok('dup still exists', e.getWebProject('webstudio', dup.id) !== null);
ok('project files deleted for p1', e.storage.readDocuments('webstudio', '_web_project_files').filter((f) => f.projectId === p1.id).length === 0);
ok('build logs deleted for p1', e.storage.readDocuments('webstudio', '_web_build_logs').filter((l) => l.projectId === p1.id).length === 0);

/* ---- delete duplicate too ---- */
e.deleteWebProject('webstudio', dup.id);
ok('all projects gone', e.listWebProjects('webstudio').length === 0);

/* ---- error handling ---- */
ok('get nonexistent project returns null', e.getWebProject('webstudio', 'nonexistent') === null);
assert.throws(() => e.deleteWebProject('webstudio', 'nonexistent'), /not found/);
ok('delete nonexistent project throws', true);
ok('read missing file returns null', e.readWebProjectFile('webstudio', p1.id, 'src/missing.jsx') === null);

/* ---- dashboard template ---- */
const pDash = e.createWebProject('webstudio', {
  name: 'Dashboard',
  template: 'dashboard',
  entryPoint: 'src/App.jsx',
});
ok('dashboard template created', pDash.files.length >= 4);
const dashboardApp = pDash.files.find((f) => f.path === 'src/App.jsx');
ok('dashboard App.jsx uses PocketDB bridge', dashboardApp.content.includes('window.PocketDB') && dashboardApp.content.includes('useState'));

/* ---- playground template ---- */
const pPlay = e.createWebProject('webstudio', {
  name: 'Playground',
  template: 'playground',
  entryPoint: 'src/App.jsx',
});
ok('playground template created', pPlay.files.length >= 4);
const playgroundApp = pPlay.files.find((f) => f.path === 'src/App.jsx');
ok('playground App.jsx has interactive state', playgroundApp.content.includes('useState') && playgroundApp.content.includes('onClick'));

/* ---- templates share package.json ---- */
ok('all templates have package.json', pDash.files.some((f) => f.path === 'package.json') && pPlay.files.some((f) => f.path === 'package.json'));

/* ---- creating projects preserves earlier projects' files ---- */
const preserve = e.createWebProject('webstudio', {
  name: 'Preserve',
  template: 'blank',
  entryPoint: 'src/main.jsx',
});
e.writeWebProjectFile('webstudio', preserve.id, 'src/App.jsx', 'export default () => <b>keep</b>;\n', 'jsx');
const beforeCount = e.getWebProject('webstudio', pDash.id).files.length;
const preserveAgain = e.createWebProject('webstudio', {
  name: 'Preserve 2',
  template: 'blank',
  entryPoint: 'src/main.jsx',
});
ok('creating a project preserves other projects files', e.getWebProject('webstudio', pDash.id).files.length === beforeCount);
ok('new project has its own starter files', e.getWebProject('webstudio', preserveAgain.id).files.length >= 4);

/* ---- duplicating preserves everybody else ---- */
const dupOfPreserve = e.duplicateWebProject('webstudio', preserve.id);
const dashAfterDup = e.getWebProject('webstudio', pDash.id);
ok('duplicating preserves other projects files', dashAfterDup.files.length === beforeCount);
ok('duplicate copies edited file', dupOfPreserve.files.some((f) => f.path === 'src/App.jsx' && f.content.includes('keep')));
ok('duplicate retained starter files', dupOfPreserve.files.length >= 4);

/* ---- update metadata roundtrip ---- */
const metaUpdated = e.updateWebProject('webstudio', preserve.id, {
  name: 'Preserve renamed',
  description: 'updated',
  entryPoint: 'src/main.jsx',
  dataCollection: 'people',
  allowWrites: true,
});
ok('update keeps data collection', metaUpdated.dataCollection === 'people');
ok('update keeps allow writes', metaUpdated.allowWrites === true);

/* ---- imported-folder metadata + bulk file replacement ---- */
const imported = e.createWebProject('webstudio', {
  name: 'Imported folder',
  template: 'imported',
  entryPoint: 'src/main.jsx',
  sourcePath: path.join(dir, 'react-source'),
  mountId: 'app',
});
ok('imported project records sourcePath', path.isAbsolute(imported.sourcePath) && imported.sourcePath.endsWith('react-source'), imported.sourcePath);
ok('imported project records mountId', imported.mountId === 'app');
const dashboardBeforeReplace = e.getWebProject('webstudio', pDash.id).files.length;
const replaced = e.replaceWebProjectFiles('webstudio', imported.id, [
  { path: 'index.html', content: '<div id="app"></div>', type: 'html' },
  { path: 'src/main.jsx', content: 'export default () => null;\n', type: 'jsx' },
]);
ok('bulk replace returns every file', replaced.length === 2);
const importedReloaded = e.getWebProject('webstudio', imported.id);
ok('bulk replace swaps the starter files', importedReloaded.files.length === 2 && importedReloaded.files.some((f) => f.path === 'src/main.jsx'));
ok('bulk replace keeps other projects intact', e.getWebProject('webstudio', pDash.id).files.length === dashboardBeforeReplace);
const importedDup = e.duplicateWebProject('webstudio', imported.id);
ok('duplicated import keeps sourcePath and mountId', importedDup.sourcePath === imported.sourcePath && importedDup.mountId === 'app');
ok('duplicated import copies imported files', importedDup.files.length === 2);

/* ---- empty DB state ---- */
e.createDatabase('empty');
ok('empty DB has no projects', e.listWebProjects('empty').length === 0);

console.log(`\nALL ${passed} WEB STUDIO TESTS PASSED`);
fs.rmSync(dir, { recursive: true, force: true });