/**
 * PocketDB Web Studio — React project folder import.
 *
 * The native folder picker hands us a directory; this module turns it into a
 * virtual PocketDB project:
 *
 *  - every text/config file is imported, including dotfiles, `.env` files and
 *    lockfiles, so a picked repository really is complete;
 *  - node_modules, build output and VCS metadata are never copied;
 *  - binary assets are listed as read-only tree entries, but their bytes stay
 *    on disk and are resolved by the offline bundler when the project is built
 *    (the original folder is remembered as `sourcePath`);
 *  - `.env` values are stored in the local PocketDB data directory, so export
 *    or share a project only after checking for secrets;
 *  - limits keep a stray folder (e.g. the user's whole home directory) from
 *    stalling the renderer.
 *
 * The module has no Electron dependency so it can be unit tested directly.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_FILES = 3000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.output', '.svelte-kit', '.cache', '.vite', '.turbo',
  '.vercel', '.netlify', '.idea', '.vscode', '.gradle', '.parcel-cache',
]);

/* Files that are never useful in the editor. Everything else is included when
 * it decodes as text — including dotfiles, `.env` files and lockfiles. */
const SKIP_FILES = new Set(['.ds_store', 'thumbs.db']);

const ENTRY_CANDIDATES = [
  'src/main.tsx', 'src/main.jsx', 'src/main.ts', 'src/main.js',
  'src/index.tsx', 'src/index.jsx', 'src/index.ts', 'src/index.js',
  'src/App.tsx', 'src/App.jsx', 'src/App.ts', 'src/App.js',
  'main.tsx', 'main.jsx', 'main.ts', 'main.js',
  'index.tsx', 'index.jsx', 'index.ts', 'index.js',
  'App.tsx', 'App.jsx', 'App.ts', 'App.js',
];

const VITE_CONFIGS = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.cjs'];
const MAX_PROJECT_SEARCH_DEPTH = 3;

const TYPE_BY_EXT = {
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
  '.ts': 'ts', '.tsx': 'tsx', '.css': 'css', '.html': 'html', '.htm': 'html',
  '.json': 'json', '.md': 'md', '.svg': 'svg', '.txt': 'text',
  '.yml': 'yaml', '.yaml': 'yaml',
};

const MOUNT_RE = /\b(?:createRoot|hydrateRoot)\s*\(|\bReactDOM\s*\.\s*(?:render|hydrate)\s*\(/;

function cleanRelative(value) {
  const raw = String(value || '').replace(/\\/g, '/').replace(/[?#].*$/, '');
  const parts = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function fileType(filePath) {
  return TYPE_BY_EXT[path.posix.extname(filePath).toLowerCase()] || 'text';
}

function readPackageJson(folderPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folderPath, 'package.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Project files as seen from the React app folder. When the app is nested in a
 * repository, virtual paths stay repository-relative (so `backend/` is part of
 * the project) while entry/alias detection works on app-relative paths.
 */
function appFileView(files, appRoot) {
  if (!appRoot) {
    return {
      files,
      byPath: new Map(files.map((file) => [file.path, file])),
    };
  }
  const prefix = `${appRoot}/`;
  const scoped = files
    .filter((file) => file.path.startsWith(prefix))
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
  return {
    files: scoped,
    byPath: new Map(scoped.map((file) => [file.path, file])),
  };
}

function hasReactDependency(pkg) {
  return Boolean(
    pkg &&
    ((pkg.dependencies && pkg.dependencies.react) ||
      (pkg.devDependencies && pkg.devDependencies.react))
  );
}

/** The first conventional entry file that exists directly in `dir`. */
function entryFileIn(dir) {
  for (const candidate of ENTRY_CANDIDATES) {
    try {
      if (fs.statSync(path.join(dir, candidate)).isFile()) return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Find the React app inside a repository/monorepo folder.
 *
 * Users commonly pick a repo root where the app lives one level down
 * (`client/`, `frontend/`, `website123/`, ...). Use that folder as the build
 * target while the whole repository remains part of the imported project.
 */
function findNestedReactProject(selectedRoot) {
  const candidates = [];
  const queue = [{ dir: selectedRoot, depth: 0, relative: '' }];
  while (queue.length) {
    const current = queue.shift();
    if (current.depth >= MAX_PROJECT_SEARCH_DEPTH) continue;

    let entries;
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of entries) {
      if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue;
      if (dirent.name.startsWith('.') || IGNORE_DIRS.has(dirent.name.toLowerCase())) continue;

      const dir = path.join(current.dir, dirent.name);
      const relative = current.relative ? `${current.relative}/${dirent.name}` : dirent.name;
      const pkg = readPackageJson(dir);
      const reactDep = hasReactDependency(pkg);
      const entry = entryFileIn(dir);
      const hasIndex = fs.existsSync(path.join(dir, 'index.html'));
      const hasVite = VITE_CONFIGS.some((name) => fs.existsSync(path.join(dir, name)));
      const hasSrc = isDirectory(path.join(dir, 'src'));

      // A nested entry file is only convincing when the folder also looks
      // like a web app. This avoids importing a backend's src/main.js.
      const eligible = Boolean(
        (entry && (reactDep || hasIndex || hasVite)) ||
        (reactDep && hasSrc)
      );
      if (eligible) {
        candidates.push({
          root: dir,
          relative,
          depth: current.depth + 1,
          reactDep,
          entry: Boolean(entry),
        });
      }

      queue.push({ dir, depth: current.depth + 1, relative });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) =>
    Number(b.reactDep) - Number(a.reactDep) ||
    Number(b.entry) - Number(a.entry) ||
    a.depth - b.depth ||
    a.relative.localeCompare(b.relative)
  );
  const best = candidates[0];
  return {
    root: best.root,
    relative: best.relative,
    nested: true,
    alternatives: candidates.slice(1).map((candidate) => candidate.relative),
  };
}

/** Decide whether the picked folder is the app or a repo containing it. */
function locateReactProject(selectedRoot) {
  const pkg = readPackageJson(selectedRoot);
  const hasSrc = isDirectory(path.join(selectedRoot, 'src'));
  const hasIndex = fs.existsSync(path.join(selectedRoot, 'index.html'));
  const hasVite = VITE_CONFIGS.some((name) => fs.existsSync(path.join(selectedRoot, name)));

  if (
    entryFileIn(selectedRoot) ||
    hasIndex ||
    (hasReactDependency(pkg) && hasSrc) ||
    (hasVite && hasSrc)
  ) {
    return { root: selectedRoot, relative: '', nested: false, alternatives: [] };
  }

  return findNestedReactProject(selectedRoot) || {
    root: selectedRoot,
    relative: '',
    nested: false,
    alternatives: [],
  };
}

function semverMajor(value) {
  const match = String(value || '').match(/(\d+)(?:\.\d+)?/);
  return match ? Number(match[1]) : null;
}

function detectReactMajor(sourcePath, pkg) {
  const declared =
    (pkg && pkg.dependencies && pkg.dependencies.react) ||
    (pkg && pkg.devDependencies && pkg.devDependencies.react);
  const fromPackage = semverMajor(declared);
  if (fromPackage) return fromPackage;

  try {
    const installed = JSON.parse(
      fs.readFileSync(path.join(sourcePath, 'node_modules', 'react', 'package.json'), 'utf8')
    );
    return semverMajor(installed.version) || 18;
  } catch {
    return 18;
  }
}

/** Pull an entry from the Vite/CRA index.html if package.json is silent. */
function entryFromIndexHtml(html) {
  const scripts = [];
  const re = /<script\b([^>]*)>/gi;
  let match;
  while ((match = re.exec(html))) {
    const attrs = match[1] || '';
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!src) continue;
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
    scripts.push({ src: cleanRelative(src[1]), module: isModule });
  }
  scripts.sort((a, b) => Number(b.module) - Number(a.module));
  return scripts.map((item) => item.src);
}

function detectEntry(files, pkg) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const indexHtml = byPath.get('index.html');
  const htmlEntries = indexHtml ? entryFromIndexHtml(indexHtml.content) : [];
  const packageEntries = pkg
    ? [pkg.source, pkg.module, pkg.main].map(cleanRelative).filter(Boolean)
    : [];

  const ordered = [];
  const add = (value) => {
    const clean = cleanRelative(value);
    if (clean && !ordered.includes(clean)) ordered.push(clean);
  };
  htmlEntries.forEach(add);
  packageEntries.forEach(add);
  ENTRY_CANDIDATES.forEach(add);

  const existing = ordered.filter((candidate) => byPath.has(candidate));
  const mounting = existing.find((candidate) => MOUNT_RE.test(byPath.get(candidate).content || ''));
  if (mounting) return { entryPath: mounting, needsWrapper: false };

  const first = existing[0];
  if (first) return { entryPath: first, needsWrapper: true };

  // A project may keep the component somewhere non-standard but still have an
  // index.html pointing at a module that was skipped. Give a precise error.
  return null;
}

function detectMountId(entrySource, indexHtml) {
  const fromEntry = String(entrySource || '').match(
    /getElementById\s*\(\s*['"]([^'"]+)['"]/
  );
  if (fromEntry) return fromEntry[1];

  const ids = [];
  const re = /\bid\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = re.exec(String(indexHtml || '')))) ids.push(match[1]);
  const friendly = ids.find((id) => ['root', 'app', 'main'].includes(id.toLowerCase()));
  return friendly || ids[0] || 'root';
}

function wrapperFor(entryPath, mountId, reactMajor) {
  const importPath = `../${cleanRelative(entryPath)}`;
  const mount = JSON.stringify(mountId || 'root');
  const appResolution = `const App = Entry.default || Entry.App || (() => null);`;
  if (Number(reactMajor) < 18) {
    return `import React from 'react';
import ReactDOM from 'react-dom';
import * as Entry from '${importPath}';
${appResolution}
ReactDOM.render(<App />, document.getElementById(${mount}));
`;
  }
  return `import React from 'react';
import { createRoot } from 'react-dom/client';
import * as Entry from '${importPath}';
${appResolution}
const root = document.getElementById(${mount});
if (root) createRoot(root).render(<React.StrictMode><App /></React.StrictMode>);
`;
}

function shouldSkipFile(name) {
  const lower = name.toLowerCase();
  if (SKIP_FILES.has(lower)) return true;
  if (/\.(?:map|log)$/i.test(lower)) return true;
  return false;
}

/**
 * Decode text files and reject binary ones. UTF-16 files (common on Windows)
 * are honoured when they carry a BOM; everything else must survive a control
 * character check before it is stored in the database.
 */
function decodeTextFile(buffer) {
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      return buffer.toString('utf16le').replace(/^\uFEFF/, '');
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff && buffer.length % 2 === 0) {
      const swapped = Buffer.from(buffer);
      swapped.swap16();
      return swapped.toString('utf16le').replace(/^\uFEFF/, '');
    }
  }
  // A null byte is the cheap, reliable binary signal for UTF-8-ish content.
  if (buffer.includes(0)) return null;

  // Some binaries contain no null bytes. Treat a meaningful share of control
  // characters (everything except tab/newline/carriage return/form feed) as
  // binary even when the file has no BOM.
  const sample = Math.min(buffer.length, 8192);
  let control = 0;
  for (let i = 0; i < sample; i += 1) {
    const byte = buffer[i];
    if (byte < 7 || (byte > 13 && byte < 32)) control += 1;
  }
  if (sample > 0 && control / sample > 0.05) return null;

  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

function walkFiles(root) {
  const files = [];
  const warnings = [];
  let bytes = 0;
  let skipped = 0;
  let directories = 0;
  let binary = 0;
  let truncated = false;

  const stack = [root];
  while (stack.length) {
    if (files.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      warnings.push(`Could not read ${path.relative(root, dir) || '.'}: ${err.message}`);
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        break;
      }
      const absolute = path.join(dir, dirent.name);
      const relative = cleanRelative(path.relative(root, absolute));

      if (dirent.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      if (dirent.isDirectory()) {
        // Dotfolders such as `.github` are part of the repo too; only build
        // output, VCS metadata and dependency folders are ignored.
        if (IGNORE_DIRS.has(dirent.name.toLowerCase())) continue;
        directories += 1;
        stack.push(absolute);
        continue;
      }
      if (!dirent.isFile()) continue;
      if (shouldSkipFile(dirent.name)) {
        skipped += 1;
        continue;
      }

      let stat;
      try {
        stat = fs.statSync(absolute);
      } catch {
        skipped += 1;
        continue;
      }

      let buffer;
      try {
        if (stat.size > MAX_FILE_BYTES) {
          // Read only a prefix for large files: binaries only need a tree
          // placeholder, and oversized text files are reported as skipped.
          const fd = fs.openSync(absolute, 'r');
          try {
            buffer = Buffer.alloc(Math.min(stat.size, 8192));
            fs.readSync(fd, buffer, 0, buffer.length, 0);
          } finally {
            fs.closeSync(fd);
          }
        } else {
          buffer = fs.readFileSync(absolute);
        }
      } catch {
        skipped += 1;
        continue;
      }

      const content = decodeTextFile(buffer);
      if (content === null) {
        // Binary assets are visible in the explorer but their bytes stay on
        // disk; esbuild loads them through `sourcePath` during a build.
        files.push({
          path: relative,
          content: '',
          type: fileType(relative),
          binary: true,
          size: stat.size,
        });
        binary += 1;
        continue;
      }

      if (stat.size > MAX_FILE_BYTES) {
        warnings.push(`${relative} is larger than ${Math.round(MAX_FILE_BYTES / 1024)} KB and was skipped.`);
        skipped += 1;
        continue;
      }
      if (bytes + buffer.length > MAX_TOTAL_BYTES) {
        warnings.push(`Import stopped at ${Math.round(MAX_TOTAL_BYTES / (1024 * 1024))} MB.`);
        truncated = true;
        break;
      }

      files.push({ path: relative, content, type: fileType(relative) });
      bytes += buffer.length;
    }
  }

  if (binary > 0) {
    warnings.push(
      `${binary} binary asset(s) are listed in the explorer and loaded from the project folder when the preview builds.`
    );
  }
  if (truncated) {
    warnings.push(`Only the first ${MAX_FILES} files (up to ${Math.round(MAX_TOTAL_BYTES / (1024 * 1024))} MB) were imported.`);
  }

  return { files, warnings, skipped, directories, bytes, binary, truncated };
}

function projectName(pkg, root) {
  const candidate = String((pkg && pkg.name) || path.basename(root) || 'react-app')
    .replace(/[\\/:*?"<>|]/g, '-')
    .trim()
    .slice(0, 100);
  return candidate || 'react-app';
}

/**
 * Scan a React project folder and prepare it for storage in PocketDB.
 *
 * @param {string} folderPath absolute folder selected by the user
 * @returns {{
 *   name: string, description: string, entryPoint: string, mountId: string,
 *   sourcePath: string, appRoot: string, reactMajor: number,
 *   files: Array<{path:string, content:string, type:string, binary?:boolean, size?:number}>,
 *   stats: {files:number, bytes:number, skipped:number, directories:number, binary:number},
 *   warnings: string[]
 * }}
 */
function scanReactProjectFolder(folderPath) {
  const selectedRoot = path.resolve(String(folderPath || ''));
  let stat;
  try {
    stat = fs.statSync(selectedRoot);
  } catch {
    throw new Error('That folder could not be opened.');
  }
  if (!stat.isDirectory()) throw new Error('Choose a project folder, not a file.');

  /* A picked repository often contains the React app in a subdirectory
     (`website123/`) next to backend, docs and other folders. Import the whole
     repository so those files stay visible and usable in the terminal, but
     remember which subfolder is the React app that builds the preview. */
  const located = locateReactProject(selectedRoot);
  const appRoot = located.nested ? located.relative : '';
  const workspaceRoot = located.nested ? selectedRoot : located.root;
  const appDir = appRoot ? path.join(workspaceRoot, ...appRoot.split('/')) : workspaceRoot;

  const pkg = readPackageJson(appDir);
  if (!pkg) {
    // It is still possible to import a bare source folder; package.json is
    // optional. Keep going so folders copied from a template work too.
  }

  const walked = walkFiles(workspaceRoot);
  if (!walked.files.length) {
    throw new Error(
      appRoot
        ? `The repository did not contain any importable source files (looking at "${appRoot}" for the React app).`
        : 'No React source files were found in that folder.'
    );
  }

  const appView = appFileView(walked.files, appRoot);
  if (!appView.files.length) {
    throw new Error(
      `The React app in "${appRoot}" did not contain any importable source files.`
    );
  }
  const entry = detectEntry(appView.files, pkg);
  if (!entry) {
    throw new Error(
      appRoot
        ? `No React entry point was found in "${appRoot}". Select the folder that contains src/main.* or add an index.html entry script.`
        : 'No React entry point was found. Looked for src/main.*, src/index.*, src/App.* and index.html scripts.'
    );
  }

  const entryFile = appView.byPath.get(entry.entryPath);
  const indexHtml = appView.byPath.get('index.html');
  const mountId = detectMountId(entryFile.content, indexHtml && indexHtml.content);
  const reactMajor = detectReactMajor(appDir, pkg);

  let entryPoint = appRoot ? `${appRoot}/${entry.entryPath}` : entry.entryPath;
  const warnings = [...walked.warnings];
  if (located.nested) {
    const others = located.alternatives.length
      ? ` Other React apps were imported as files: ${located.alternatives.join(', ')}.`
      : '';
    warnings.unshift(
      `Imported the whole repository; Web Studio builds the React app in "${appRoot}".${others}`
    );
  }
  if (entry.needsWrapper) {
    let relativeWrapper = '.pocketdb/entry.jsx';
    if (appView.byPath.has(relativeWrapper)) relativeWrapper = '.pocketdb/pocketdb-entry.jsx';
    const wrapperPath = appRoot ? `${appRoot}/${relativeWrapper}` : relativeWrapper;
    walked.files.push({
      path: wrapperPath,
      content: wrapperFor(entry.entryPath, mountId, reactMajor),
      type: 'jsx',
    });
    entryPoint = wrapperPath;
    warnings.push(
      `Generated a React mount wrapper because ${entry.entryPath} does not mount the app itself.`
    );
  }

  return {
    name: projectName(pkg, appDir),
    description: (pkg && pkg.description) || `Imported from ${workspaceRoot}`,
    entryPoint,
    mountId,
    sourcePath: workspaceRoot,
    appRoot,
    reactMajor,
    files: walked.files,
    stats: {
      files: walked.files.length,
      bytes: walked.bytes,
      skipped: walked.skipped,
      directories: walked.directories,
      binary: walked.binary,
    },
    warnings,
  };
}

module.exports = {
  scanReactProjectFolder,
  cleanRelative,
  detectEntry,
  detectMountId,
  wrapperFor,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
};
