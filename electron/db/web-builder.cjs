/**
 * PocketDB Web Studio — offline compiler/bundler.
 *
 * Everything here runs locally: esbuild (bundled with the app) transpiles
 * JSX/TSX and bundles the project's virtual files, PostCSS parses stylesheets,
 * and React/ReactDOM are inlined from node_modules. No network access, no npm
 * installs, no CDN.
 *
 * The module is intentionally engine-agnostic: callers pass a project record
 * and its files as read from the PocketDB engine.
 */
'use strict';

const path = require('path');
const fs = require('fs');

/* ------------------------------------------------------------------ */
/* Path helpers for the virtual file tree                              */
/* ------------------------------------------------------------------ */

/** Normalize "src/./components/../App.jsx" → "src/App.jsx". */
function normalizePath(input) {
  const parts = [];
  for (const part of String(input || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

const RESOLVE_EXTENSIONS = ['.jsx', '.tsx', '.js', '.mjs', '.cjs', '.ts', '.json', '.css'];
const INDEX_FILES = ['index.jsx', 'index.tsx', 'index.js', 'index.ts'];

/**
 * esbuild spawns a native executable. In a packaged Electron app only the JS
 * wrapper is inside app.asar; the executable is unpacked (see `asarUnpack` in
 * package.json) under app.asar.unpacked. Point esbuild at that copy before it
 * is required so the offline compiler works from the installed app too.
 */
function unpackAsarPath(filePath) {
  return filePath.replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`
  );
}

function ensureEsbuildBinaryPath() {
  if (process.env.ESBUILD_BINARY_PATH) return;
  try {
    const root = path.join(__dirname, '..', '..', 'node_modules', '@esbuild');
    for (const pkg of fs.readdirSync(root)) {
      for (const bin of ['esbuild.exe', 'esbuild']) {
        const asarPath = path.join(root, pkg, bin);
        if (!fs.existsSync(asarPath)) continue;
        const unpacked = unpackAsarPath(asarPath);
        if (fs.existsSync(unpacked)) {
          process.env.ESBUILD_BINARY_PATH = unpacked;
          return;
        }
      }
    }
  } catch {
    /* Dev mode: esbuild resolves its own binary. */
  }
}

/** Resolve a relative import against the importing virtual file. */
function resolveVirtualImport(byPath, importer, request) {
  const cleanImporter = importer && !importer.startsWith('<') ? importer : '';
  const dir = cleanImporter.includes('/')
    ? cleanImporter.slice(0, cleanImporter.lastIndexOf('/'))
    : '';
  const target = normalizePath(`${dir}/${request}`);

  if (byPath[target]) return target;
  for (const ext of RESOLVE_EXTENSIONS) {
    if (byPath[target + ext]) return target + ext;
  }
  for (const index of INDEX_FILES) {
    const candidate = normalizePath(`${target}/${index}`);
    if (byPath[candidate]) return candidate;
  }
  return null;
}

function loaderFor(filePath) {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === '.jsx') return 'jsx';
  if (ext === '.tsx') return 'tsx';
  if (ext === '.ts') return 'ts';
  // Many CRA-era projects keep JSX inside .js files. esbuild's JSX loader is
  // a superset of its JS loader, so this is safe for plain JavaScript too.
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'jsx';
  if (ext === '.json') return 'json';
  if (ext === '.css') return 'css';
  if (ext === '.svg') return 'dataurl';
  if (ext === '.md' || ext === '.txt') return 'text';
  return 'text';
}

const ASSET_LOADERS = {
  '.png': 'dataurl',
  '.jpg': 'dataurl',
  '.jpeg': 'dataurl',
  '.gif': 'dataurl',
  '.webp': 'dataurl',
  '.avif': 'dataurl',
  '.ico': 'dataurl',
  '.svg': 'dataurl',
  '.woff': 'dataurl',
  '.woff2': 'dataurl',
  '.ttf': 'dataurl',
  '.otf': 'dataurl',
  '.eot': 'dataurl',
  '.mp3': 'dataurl',
  '.wav': 'dataurl',
  '.mp4': 'dataurl',
  '.webm': 'dataurl',
  '.pdf': 'dataurl',
};

/** Keep disk fallbacks inside the imported project root. */
function insideRoot(root, candidate) {
  if (!root) return false;
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve a non-virtual import against the imported project folder. This is
 * only used when the user opened a real folder: node_modules stays on disk
 * (no network) and binary assets that were not copied into PocketDB are still
 * available to the compiler.
 */
function resolveDiskImport(root, importer, request, appDir) {
  if (!root) return null;
  const clean = String(request || '');

  if (clean.startsWith('/')) {
    const rel = normalizePath(clean);
    const bases = [];
    if (appDir && insideRoot(root, appDir)) {
      // Vite serves absolute asset paths from the app's public folder.
      bases.push(path.join(appDir, 'public'), appDir);
    }
    bases.push(path.join(root, 'public'), root);
    for (const base of bases) {
      const candidate = path.join(base, rel);
      if (insideRoot(root, candidate) && isFile(candidate)) return candidate;
    }
    return null;
  }

  if (clean.startsWith('.')) {
    const importerDir = importer && path.isAbsolute(importer)
      ? path.dirname(importer)
      : path.join(root, importer ? path.posix.dirname(importer) : '');
    const candidate = path.resolve(importerDir, clean);
    if (insideRoot(root, candidate) && isFile(candidate)) return candidate;
    return null;
  }

  return null;
}

/** Vite-style aliases handled offline: @/ and ~/ both point at the app's src/. */
function resolveAlias(byPath, importer, request, aliases = [], srcPrefix = 'src') {
  for (const alias of aliases) {
    let target = null;
    if (alias.wildcard) {
      if (!request.startsWith(alias.prefix)) continue;
      target = normalizePath(`${alias.target}${request.slice(alias.prefix.length)}`);
    } else {
      if (request !== alias.prefix) continue;
      target = normalizePath(alias.target);
    }
    if (!target) continue;
    if (byPath[target]) return target;
    for (const ext of RESOLVE_EXTENSIONS) {
      if (byPath[target + ext]) return target + ext;
    }
    for (const index of INDEX_FILES) {
      const candidate = normalizePath(`${target}/${index}`);
      if (byPath[candidate]) return candidate;
    }
  }

  if (!request.startsWith('@/') && !request.startsWith('~/')) return null;
  const base = normalizePath(`${srcPrefix}/${request.slice(2)}`);
  if (byPath[base]) return base;
  for (const ext of RESOLVE_EXTENSIONS) {
    if (byPath[base + ext]) return base + ext;
  }
  for (const index of INDEX_FILES) {
    const candidate = normalizePath(`${base}/${index}`);
    if (byPath[candidate]) return candidate;
  }
  return null;
}

/** Strip // and /* *\/ comments plus trailing commas from tsconfig-style JSON. */
function parseJsonLoose(text) {
  let output = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false;
        output += char;
      }
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      output += char;
      if (char === '\\') {
        output += next || '';
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    output += char;
  }
  return JSON.parse(output.replace(/,\s*([}\]])/g, '$1'));
}

/**
 * Read TypeScript/JavaScript path aliases ("@ui/*": ["src/ui/*"]). Vite and
 * CRA projects often rely on these, so the offline compiler honors them too.
 */
function readProjectAliases(byPath, appRoot = '') {
  const aliases = [];
  const configPrefix = appRoot ? `${appRoot}/` : '';
  for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.app.json']) {
    const file = byPath[`${configPrefix}${name}`];
    if (!file) continue;
    let config;
    try {
      config = parseJsonLoose(file.content || '');
    } catch {
      continue;
    }
    const options = config && config.compilerOptions;
    if (!options || !options.paths) continue;
    const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : '.';
    for (const [pattern, targets] of Object.entries(options.paths)) {
      if (!pattern || pattern === '*' || !Array.isArray(targets) || targets.length === 0) continue;
      const first = String(targets[0] || '');
      if (!first) continue;
      if (pattern.endsWith('/*')) {
        const prefix = pattern.slice(0, -1);
        const target = normalizePath(
          path.posix.join(configPrefix, baseUrl, first.replace(/\*$/, ''))
        );
        if (prefix && target) aliases.push({ prefix, target: `${target}/`, wildcard: true });
      } else {
        const target = normalizePath(path.posix.join(configPrefix, baseUrl, first));
        if (pattern && target) aliases.push({ prefix: pattern, target, wildcard: false });
      }
    }
  }
  if (appRoot) {
    // The conventional fallbacks must point inside the nested app, not at the
    // repository root next to its backend.
    aliases.push({ prefix: '@/', target: `${appRoot}/src/`, wildcard: true });
    aliases.push({ prefix: '~/', target: `${appRoot}/src/`, wildcard: true });
  }
  // Longest prefix first so "@ui/icons" wins over "@ui".
  aliases.sort((a, b) => b.prefix.length - a.prefix.length);
  return aliases;
}

function jsxOptions() {
  return {
    jsx: 'automatic',
    jsxImportSource: 'react',
  };
}

/* ------------------------------------------------------------------ */
/* Inlined React runtime + preview bridge                              */
/* ------------------------------------------------------------------ */

function readReactUmd() {
  const reactDir = path.dirname(require.resolve('react/package.json'));
  const reactDomDir = path.dirname(require.resolve('react-dom/package.json'));
  const read = (dir, name) => {
    const file = path.join(dir, 'umd', name);
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  };
  return {
    react: read(reactDir, 'react.development.js'),
    reactDom: read(reactDomDir, 'react-dom.development.js'),
  };
}

/** Escape a closing script tag inside an inline <script>. */
function safeScript(code) {
  return String(code || '').replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Console/error capture + the project-scoped data bridge. The bridge is a
 * postMessage RPC into the parent studio, which is the only code allowed to
 * touch the PocketDB database.
 */
function runtimeShim(meta) {
  return `
(function () {
  var META = ${JSON.stringify(meta)};

  function send(message) {
    try { parent.postMessage(message, '*'); } catch (e) { /* detached iframe */ }
  }

  function stringify(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack || value.message;
    try {
      return JSON.stringify(value, function (key, val) {
        return typeof val === 'function' ? '[Function ' + (val.name || 'anonymous') + ']' : val;
      });
    } catch (e) {
      return String(value);
    }
  }

  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      send({ source: 'pocketdb-preview', level: level, text: args.map(stringify).join(' ') });
      if (original) original.apply(console, arguments);
    };
  });

  window.addEventListener('error', function (event) {
    var where = event.filename ? ' (' + event.filename + ':' + event.lineno + ')' : '';
    send({ source: 'pocketdb-preview', level: 'error', text: 'Uncaught error: ' + event.message + where });
  });

  window.addEventListener('unhandledrejection', function (event) {
    send({ source: 'pocketdb-preview', level: 'error', text: 'Unhandled promise rejection: ' + stringify(event.reason) });
  });

  var pending = {};
  var seq = 0;

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'pocketdb-sdk-response') return;
    var entry = pending[data.id];
    if (!entry) return;
    delete pending[data.id];
    if (data.ok) entry.resolve(data.data);
    else entry.reject(new Error(data.error || 'PocketDB request failed'));
  });

  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'pdb-' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      send(Object.assign({ source: 'pocketdb-sdk', id: id, method: method }, params || {}));
    });
  }

  function optionsFor(collectionOrOptions, maybeOptions) {
    if (typeof collectionOrOptions === 'string') return Object.assign({ collection: collectionOrOptions }, maybeOptions || {});
    return Object.assign({}, collectionOrOptions || {});
  }

  window.PocketDB = {
    info: function () {
      return { db: META.db, project: META.project, projectId: META.projectId, offline: true, allowWrites: META.allowWrites };
    },
    defaultCollection: META.collection,
    find: function (collectionOrOptions, maybeOptions) {
      var opts = optionsFor(collectionOrOptions, maybeOptions);
      if (!opts.collection) opts.collection = META.collection;
      return request('find', opts);
    },
    count: function (collectionOrOptions, maybeOptions) {
      var opts = optionsFor(collectionOrOptions, maybeOptions);
      if (!opts.collection) opts.collection = META.collection;
      return request('count', opts);
    },
    listCollections: function () { return request('collections'); },
    insert: function (doc, collection) {
      return request('insert', { collection: collection || META.collection, doc: doc });
    },
  };
})();
`;
}

/* ------------------------------------------------------------------ */
/* esbuild error normalization                                         */
/* ------------------------------------------------------------------ */

function formatErrors(errors, stage) {
  return (errors || []).map((e) => ({
    stage,
    text: e.text || e.message || String(e),
    file: e.location && e.location.file ? e.location.file : null,
    line: e.location && e.location.line ? e.location.line : null,
    column: e.location && e.location.column ? e.location.column : null,
  }));
}

/* ------------------------------------------------------------------ */
/* Main build                                                          */
/* ------------------------------------------------------------------ */

/**
 * Build a project into a self-contained preview document.
 *
 * @param {{ project: object, files: Array<{path:string, content:string, type?:string}> }} input
 * @returns {Promise<{ok:boolean, html?:string, steps:Array, errors:Array, durationMs:number, details?:object}>}
 */
async function buildWebProject({ project, files }) {
  const startedAt = Date.now();
  const steps = [];
  const errors = [];
  const sourcePath = project.sourcePath && fs.existsSync(project.sourcePath)
    ? path.resolve(project.sourcePath)
    : null;
  /* Folder imports may contain a whole repository with the React app nested in
     a subfolder. Build from that app folder while `sourcePath` stays the
     repository root used by the terminal and the file explorer. */
  const appRoot = normalizePath(project.appRoot || '').replace(/^\/+|\/+$/g, '');
  let appDir = sourcePath;
  if (sourcePath && appRoot) {
    const candidate = path.resolve(sourcePath, ...appRoot.split('/'));
    if (insideRoot(sourcePath, candidate)) appDir = candidate;
  }
  const inApp = (filePath) =>
    !appRoot || filePath === appRoot || filePath.startsWith(`${appRoot}/`);

  const diskReact = Boolean(
    appDir &&
    fs.existsSync(path.join(appDir, 'node_modules', 'react', 'package.json')) &&
    fs.existsSync(path.join(appDir, 'node_modules', 'react-dom', 'package.json'))
  );
  const diskModules = Boolean(
    (appDir && fs.existsSync(path.join(appDir, 'node_modules'))) ||
    (sourcePath && fs.existsSync(path.join(sourcePath, 'node_modules')))
  );
  const mountId = /^[A-Za-z0-9_-]{1,64}$/.test(project.mountId || '') ? project.mountId : 'root';

  const finish = (ok, extra = {}) => ({
    ok,
    steps,
    errors,
    durationMs: Date.now() - startedAt,
    ...extra,
  });

  const pushStep = (stage, status, output, durationMs, stageErrors = []) => {
    steps.push({ stage, status, output, durationMs, errors: stageErrors });
  };

  /* 1) Load virtual files ------------------------------------------- */
  let loadStart = Date.now();
  const byPath = {};
  let binaryAssets = 0;
  for (const file of files || []) {
    if (file.binary) {
      // Binary assets are tree placeholders; esbuild loads their bytes from
      // `sourcePath` so images/fonts keep working without bloating the DB.
      binaryAssets += 1;
      continue;
    }
    const clean = normalizePath(file.path);
    if (clean) byPath[clean] = { ...file, path: clean };
  }
  const entryPath = normalizePath(project.entryPoint || 'src/main.jsx');
  if (!byPath[entryPath]) {
    const message = `Entry point "${entryPath}" was not found in this project.`;
    errors.push({ stage: 'load', text: message, file: entryPath, line: 1, column: 1 });
    pushStep('load', 'error', message, Date.now() - loadStart, errors);
    return finish(false);
  }
  const projectAliases = readProjectAliases(byPath, appRoot);
  pushStep(
    'load',
    'ok',
    `Loaded ${Object.keys(byPath).length} file(s) from the database` +
      (binaryAssets ? ` (+${binaryAssets} binary asset${binaryAssets === 1 ? '' : 's'} on disk).` : '.'),
    Date.now() - loadStart
  );

  let esbuild;
  try {
    ensureEsbuildBinaryPath();
    esbuild = require('esbuild');
  } catch (err) {
    errors.push({ stage: 'bundle', text: `Offline compiler unavailable: ${err.message}` });
    pushStep('bundle', 'error', errors[0].text, 0, errors);
    return finish(false);
  }

  /* 2) Transpile every source file (fast syntax check) --------------- */
  const transpileStart = Date.now();
  /* Only syntax-check the React app's own source. Repository siblings such as
     an Express backend are imported for editing but are not part of the bundle. */
  const sourceFiles = Object.values(byPath).filter((f) =>
    inApp(f.path) && ['jsx', 'tsx', 'ts', 'js'].includes(loaderFor(f.path))
  );
  const transpileErrors = [];
  for (const file of sourceFiles) {
    try {
      await esbuild.transform(file.content || '', {
        loader: loaderFor(file.path),
        ...jsxOptions(),
        target: 'es2020',
        sourcefile: file.path,
        format: 'esm',
        logLevel: 'silent',
      });
    } catch (err) {
      transpileErrors.push(...formatErrors(err.errors, 'transpile'));
    }
  }
  if (transpileErrors.length) {
    errors.push(...transpileErrors);
    pushStep(
      'transpile',
      'error',
      `Transpile failed with ${transpileErrors.length} error(s).`,
      Date.now() - transpileStart,
      transpileErrors
    );
    return finish(false);
  }
  pushStep('transpile', 'ok', `Transpiled ${sourceFiles.length} source file(s) — JSX/TSX → JS.`, Date.now() - transpileStart);

  /* 3) Bundle with esbuild ------------------------------------------- */
  const bundleStart = Date.now();
  const bundleErrors = [];
  const importedCss = new Set();
  let bundleResult;

  const virtualModules = {
    react: `
      const R = window.React;
      export default R;
      export const Children = R.Children;
      export const Component = R.Component;
      export const Fragment = R.Fragment;
      export const Profiler = R.Profiler;
      export const PureComponent = R.PureComponent;
      export const StrictMode = R.StrictMode;
      export const Suspense = R.Suspense;
      export const cloneElement = R.cloneElement;
      export const createContext = R.createContext;
      export const createElement = R.createElement;
      export const createFactory = R.createFactory;
      export const createRef = R.createRef;
      export const forwardRef = R.forwardRef;
      export const isValidElement = R.isValidElement;
      export const lazy = R.lazy;
      export const memo = R.memo;
      export const startTransition = R.startTransition;
      export const useCallback = R.useCallback;
      export const useContext = R.useContext;
      export const useDebugValue = R.useDebugValue;
      export const useDeferredValue = R.useDeferredValue;
      export const useEffect = R.useEffect;
      export const useId = R.useId;
      export const useImperativeHandle = R.useImperativeHandle;
      export const useInsertionEffect = R.useInsertionEffect;
      export const useLayoutEffect = R.useLayoutEffect;
      export const useMemo = R.useMemo;
      export const useReducer = R.useReducer;
      export const useRef = R.useRef;
      export const useState = R.useState;
      export const useSyncExternalStore = R.useSyncExternalStore;
      export const useTransition = R.useTransition;
      export const version = R.version;
    `,
    'react-dom': `
      const D = window.ReactDOM;
      export default D;
      export const createPortal = D.createPortal;
      export const flushSync = D.flushSync;
      export const render = D.render;
      export const hydrate = D.hydrate;
      export const unmountComponentAtNode = D.unmountComponentAtNode;
      export const findDOMNode = D.findDOMNode;
      export const unstable_batchedUpdates = D.unstable_batchedUpdates;
      export const version = D.version;
    `,
    'react-dom/client': `
      const D = window.ReactDOM;
      export const createRoot = D.createRoot;
      export const hydrateRoot = D.hydrateRoot;
      export default D;
    `,
    'react/jsx-runtime': `
      const R = window.React;
      export const Fragment = R.Fragment;
      function make(type, config, maybeKey) {
        const props = Object.assign({}, config || {});
        if (maybeKey !== undefined) props.key = maybeKey;
        return R.createElement(type, props);
      }
      export const jsx = make;
      export const jsxs = make;
      export const jsxDEV = make;
    `,
    'react/jsx-dev-runtime': `
      const R = window.React;
      export const Fragment = R.Fragment;
      function make(type, config, maybeKey) {
        const props = Object.assign({}, config || {});
        if (maybeKey !== undefined) props.key = maybeKey;
        return R.createElement(type, props);
      }
      export const jsx = make;
      export const jsxs = make;
      export const jsxDEV = make;
    `,
  };

  const virtualPlugin = {
    name: 'pocketdb-virtual-files',
    setup(build) {
      // When the project was imported from disk and ships React locally, let
      // esbuild use that copy (and every other installed package). This keeps
      // real-world projects working without a network or an npm install.
      if (!diskReact) {
        build.onResolve({ filter: /^react(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, (args) => ({
          path: args.path,
          namespace: 'pocketdb-module',
        }));
        build.onResolve({ filter: /^react-dom(\/client)?$/ }, (args) => ({
          path: args.path,
          namespace: 'pocketdb-module',
        }));
      }

      build.onResolve({ filter: /.*/ }, (args) => {
        // The synthetic entry import uses a scheme so it can never fall back
        // to a path on disk (on Windows resolveDir "/" is ambiguous).
        if (args.path.startsWith('pocketdb-entry:')) {
          return {
            path: normalizePath(args.path.slice('pocketdb-entry:'.length)),
            namespace: 'pocketdb-file',
          };
        }
        if (args.path.startsWith('http://') || args.path.startsWith('https://')) {
          return {
            errors: [{
              text: `Remote imports are disabled (offline studio): "${args.path}"`,
              location: { file: args.importer },
            }],
          };
        }

        // Files loaded from the imported project's node_modules are resolved
        // by esbuild itself. Only virtual PocketDB files need our resolver.
        if (args.importer && path.isAbsolute(args.importer)) return null;

        const alias = resolveAlias(
          byPath,
          args.importer,
          args.path,
          projectAliases,
          appRoot ? `${appRoot}/src` : 'src'
        );
        if (alias) {
          if (alias.endsWith('.css')) importedCss.add(alias);
          return { path: alias, namespace: 'pocketdb-file' };
        }

        if (args.path.startsWith('.') || args.path.startsWith('/')) {
          const resolved = args.path.startsWith('/')
            ? resolveVirtualImport(byPath, '', args.path)
            : resolveVirtualImport(byPath, args.importer, args.path);
          if (resolved) {
            if (resolved.endsWith('.css')) importedCss.add(resolved);
            return { path: resolved, namespace: 'pocketdb-file' };
          }
          // Binary assets skipped during import (images, fonts, media) still
          // live in the source folder and can be loaded from disk.
          const disk = resolveDiskImport(sourcePath, args.importer, args.path, appDir);
          if (disk) return { path: disk };
          return {
            errors: [{
              text: `Cannot resolve import "${args.path}" from "${args.importer || 'entry'}". Create the file or fix the relative path.`,
              location: { file: args.importer },
            }],
          };
        }

        // Project-relative paths such as "src/App.jsx" or public files.
        if (sourcePath) {
          const direct = byPath[normalizePath(args.path)];
          if (direct) return { path: direct.path, namespace: 'pocketdb-file' };
        }

        if (diskReact || diskModules) {
          // Default esbuild resolution finds packages in the imported
          // project's node_modules, entirely from local disk.
          return null;
        }

        return {
          errors: [{
            text: `Package "${args.path}" is not available offline. Only "react" and "react-dom" are pre-bundled.`,
            location: { file: args.importer },
          }],
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'pocketdb-file' }, (args) => {
        const file = byPath[args.path];
        const resolveDir = sourcePath
          ? path.join(sourcePath, path.posix.dirname(args.path))
          : '/';
        return {
          contents: file.content || '',
          loader: loaderFor(args.path),
          resolveDir: fs.existsSync(resolveDir) ? resolveDir : sourcePath || '/',
        };
      });
      build.onLoad({ filter: /.*/, namespace: 'pocketdb-module' }, (args) => ({
        contents: virtualModules[args.path] || 'export {};',
        loader: 'js',
        resolveDir: '/',
      }));
    },
  };

  try {
    bundleResult = await esbuild.build({
      stdin: {
        contents: `import ${JSON.stringify(`pocketdb-entry:${entryPath}`)};`,
        resolveDir: sourcePath || process.cwd(),
        sourcefile: '<pocketdb-entry>',
        loader: 'js',
      },
      bundle: true,
      write: false,
      outfile: 'pocketdb-preview.js',
      metafile: true,
      format: 'iife',
      globalName: 'PocketDBApp',
      platform: 'browser',
      target: ['es2020'],
      ...jsxOptions(),
      loader: ASSET_LOADERS,
      define: {
        'process.env.NODE_ENV': '"development"',
        'process.env.PUBLIC_URL': '""',
        'import.meta.env.MODE': '"development"',
        'import.meta.env.DEV': 'true',
        'import.meta.env.PROD': 'false',
        'import.meta.env.SSR': 'false',
        'import.meta.env.BASE_URL': '"/"',
      },
      logLevel: 'silent',
      plugins: [virtualPlugin],
    });
  } catch (err) {
    bundleErrors.push(...formatErrors(err.errors, 'bundle'));
    if (!bundleErrors.length) bundleErrors.push({ stage: 'bundle', text: err.message });
    errors.push(...bundleErrors);
    pushStep('bundle', 'error', `Bundle failed with ${bundleErrors.length} error(s).`, Date.now() - bundleStart, bundleErrors);
    return finish(false);
  }

  const decode = (contents) =>
    typeof contents === 'string' ? contents : Buffer.from(contents).toString('utf8');
  const jsOutputs = bundleResult.outputFiles.filter((f) => f.path.endsWith('.js') || f.path.endsWith('.mjs'));
  const cssOutputs = bundleResult.outputFiles.filter((f) => f.path.endsWith('.css'));
  const jsCode = jsOutputs.map((f) => decode(f.contents)).join('\n');
  const bundledCss = cssOutputs.map((f) => decode(f.contents)).join('\n');
  const inputCount = Object.keys(bundleResult.metafile?.inputs || {}).length;

  if (!jsCode) {
    bundleErrors.push({ stage: 'bundle', text: 'The bundler produced no JavaScript output. Check that the entry point renders something.' });
    errors.push(...bundleErrors);
    pushStep('bundle', 'error', bundleErrors[0].text, Date.now() - bundleStart, bundleErrors);
    return finish(false);
  }

  pushStep(
    'bundle',
    'ok',
    `Bundled ${inputCount || sourceFiles.length} module(s) → ${(Buffer.byteLength(jsCode) / 1024).toFixed(1)} KB.`,
    Date.now() - bundleStart
  );

  /* 4) Process stylesheets ------------------------------------------- */
  const cssStart = Date.now();
  const cssErrors = [];
  let postcss = null;
  try {
    postcss = require('postcss');
  } catch {
    /* PostCSS is optional; raw CSS still works. */
  }

  const cssChunks = [];
  const cssFiles = Object.values(byPath).filter(
    (f) => f.path.endsWith('.css') && inApp(f.path)
  );
  for (const file of cssFiles) {
    if (importedCss.has(file.path)) continue; // already emitted by esbuild
    try {
      if (postcss) {
        const processed = await postcss([]).process(file.content || '', { from: file.path });
        cssChunks.push(`/* ${file.path} */\n${processed.css}`);
      } else {
        cssChunks.push(`/* ${file.path} */\n${file.content || ''}`);
      }
    } catch (err) {
      cssErrors.push({ stage: 'css', text: err.message, file: file.path, line: err.line || null, column: null });
    }
  }

  if (cssErrors.length) {
    errors.push(...cssErrors);
    pushStep('css', 'error', `Stylesheet error in ${cssErrors[0].file}.`, Date.now() - cssStart, cssErrors);
    return finish(false);
  }

  const cssCode = [bundledCss, ...cssChunks].filter(Boolean).join('\n\n');
  pushStep(
    'css',
    'ok',
    `Processed ${cssFiles.length} stylesheet(s) → ${(Buffer.byteLength(cssCode) / 1024).toFixed(1)} KB.`,
    Date.now() - cssStart
  );

  /* 5) Assemble a self-contained preview ----------------------------- */
  const mountStart = Date.now();
  const runtime = diskReact ? { react: '', reactDom: '' } : readReactUmd();
  if (!diskReact && (!runtime.react || !runtime.reactDom)) {
    errors.push({ stage: 'mount', text: 'Bundled React runtime not found in node_modules.' });
    pushStep('mount', 'error', errors[0].text, 0, errors);
    return finish(false);
  }

  const meta = {
    db: project.__db || '',
    project: project.name,
    projectId: project.id,
    collection: project.dataCollection || 'sample-data',
    allowWrites: Boolean(project.allowWrites),
  };

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; media-src data: blob:;" />
<title>${escapeHtml(project.name)} · PocketDB preview</title>
<style>html,body,[id="${mountId}"]{min-height:100%;}body{margin:0;}${cssCode}</style>
</head>
<body>
<div id="${mountId}"></div>
<script>${safeScript(runtimeShim(meta))}</script>
${runtime.react ? `<script>${safeScript(runtime.react)}</script>` : ''}
${runtime.reactDom ? `<script>${safeScript(runtime.reactDom)}</script>` : ''}
<script>${safeScript(jsCode)}</script>
</body>
</html>`;

  pushStep(
    'mount',
    'ok',
    `Preview mounted — ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB document, ${inputCount || 0} module(s).`,
    Date.now() - mountStart
  );

  return finish(true, {
    html,
    details: {
      jsBytes: Buffer.byteLength(jsCode),
      cssBytes: Buffer.byteLength(cssCode),
      htmlBytes: Buffer.byteLength(html),
      modules: inputCount || 0,
      files: Object.keys(byPath).length,
      assets: binaryAssets,
      runtime: diskReact ? 'project node_modules' : 'bundled React',
      sourcePath: sourcePath || '',
      appRoot: appRoot || '',
    },
  });
}

module.exports = { buildWebProject, normalizePath, resolveVirtualImport, unpackAsarPath, ensureEsbuildBinaryPath };
