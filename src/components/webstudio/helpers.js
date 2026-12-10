/**
 * Pure helpers shared by the Web Studio UI: language/path metadata, file-tree
 * construction, formatting and the offline job-step model.
 *
 * No React and no API access lives here, which keeps the pipeline state and
 * the presentational components independent of these utilities.
 */

/* ------------------------------------------------------------------ */
/* Project templates                                                  */
/* ------------------------------------------------------------------ */

export const TEMPLATES = [
  {
    id: 'blank',
    label: 'Blank app',
    hint: 'App shell, entry point and styles',
    description: 'A clean React starting point with a component and stylesheet.',
  },
  {
    id: 'dashboard',
    label: 'DB dashboard',
    hint: 'Reads records through window.pocketdb',
    description: 'A data table and stat cards wired to a PocketDB collection.',
  },
  {
    id: 'playground',
    label: 'UI playground',
    hint: 'Interactive components and tokens',
    description: 'A small component gallery for experimenting with styles.',
  },
];

/* ------------------------------------------------------------------ */
/* Language + file metadata                                           */
/* ------------------------------------------------------------------ */

const LANG_BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', css: 'css', scss: 'scss', less: 'less',
  html: 'html', htm: 'html', json: 'json', md: 'markdown', svg: 'xml', xml: 'xml',
  txt: 'plaintext', yml: 'yaml', yaml: 'yaml',
};

const TYPE_BY_EXT = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx',
  css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html',
  json: 'json', md: 'md', svg: 'svg', txt: 'text',
};

export const extOf = (path = '') => (path.includes('.') ? path.split('.').pop().toLowerCase() : '');
export const languageOf = (path = '') => LANG_BY_EXT[extOf(path)] || 'plaintext';
export const typeOf = (path = '') => TYPE_BY_EXT[extOf(path)] || 'text';
export const baseName = (path = '') => String(path).split('/').pop() || '';
export const dirName = (path = '') => (String(path).includes('/') ? String(path).slice(0, String(path).lastIndexOf('/')) : '');

/** Normalize a user-entered project path ("/src//App.jsx" → "src/App.jsx"). */
export function normalizeProjectPath(input) {
  return String(input || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
}

/** Generated compiler metadata that must never appear as a project file. */
const INTERNAL_DIRS = new Set(['.pocketdb']);
/** Marker files used only to keep an empty folder in the tree. */
const MARKER_FILES = new Set(['.keep']);

export const isInternalPath = (path = '') =>
  String(path).split('/').some((part) => INTERNAL_DIRS.has(part));

export const isMarkerPath = (path = '') =>
  MARKER_FILES.has(String(path).split('/').pop() || '');

/**
 * A path users should see. Dotfiles such as `.env` and `.gitignore` are part
 * of an imported repository and stay visible; only compiler metadata and
 * empty-folder markers are hidden.
 */
export const isVisibleProjectPath = (path = '') => {
  const clean = normalizeProjectPath(path);
  return Boolean(clean) && !isInternalPath(clean) && !isMarkerPath(clean);
};

/* ------------------------------------------------------------------ */
/* File tree                                                          */
/* ------------------------------------------------------------------ */

/**
 * Build a nested tree from flat virtual paths. The generated `.pocketdb`
 * wrapper is compiled but hidden; `.keep` marker files are skipped as rows
 * while their directories are kept so "empty" folders still appear.
 */
export function makeTree(paths) {
  const root = { dirs: new Map(), files: [] };

  for (const raw of paths) {
    const path = normalizeProjectPath(raw);
    if (!path || isInternalPath(path)) continue;
    const parts = path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    if (isMarkerPath(path)) continue;
    node.files.push({ path, name: parts[parts.length - 1] });
  }

  const walk = (node, prefix) => [
    ...[...node.dirs.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, child]) => {
        const full = prefix ? `${prefix}/${name}` : name;
        return { type: 'dir', name, path: full, children: walk(child, full) };
      }),
    ...node.files
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((file) => ({ type: 'file', name: file.name, path: file.path })),
  ];

  return walk(root, '');
}

/* ------------------------------------------------------------------ */
/* Formatting                                                         */
/* ------------------------------------------------------------------ */

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatMs(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '—';
  return `${Math.round(value)}ms`;
}

export function clockOf(value) {
  const date = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString([], { hour12: false });
}

export function slugify(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'preview';
}

/* ------------------------------------------------------------------ */
/* Offline build/job stepper                                          */
/* ------------------------------------------------------------------ */

export const JOB_STAGES = [
  { id: 'read', label: 'Read DB files', stages: ['load'] },
  { id: 'compile', label: 'Compile TSX / CSS', stages: ['transpile', 'css'] },
  { id: 'bundle', label: 'Bundle offline', stages: ['bundle'] },
  { id: 'mount', label: 'Mount app', stages: ['mount'] },
];

/**
 * Map persisted build steps onto the four visible job stages.
 * @returns {{id:string,label:string,status:'done'|'active'|'error'|'pending',ms:number|null}[]}
 */
export function jobState(build, isBuilding) {
  const byStage = new Map((build?.steps || []).map((step) => [step.stage, step]));
  let activeClaimed = false;

  return JOB_STAGES.map((job) => {
    const steps = job.stages.map((stage) => byStage.get(stage)).filter(Boolean);
    const failed = steps.find((step) => step.status !== 'ok');
    const completed = steps.length > 0 && steps.every((step) => step.status === 'ok');
    const ms = steps.length
      ? steps.reduce((sum, step) => sum + (Number(step.durationMs) || 0), 0)
      : null;

    let status = 'pending';
    if (failed) status = 'error';
    else if (completed) status = 'done';
    else if (isBuilding && !activeClaimed) {
      status = 'active';
      activeClaimed = true;
    }
    return { id: job.id, label: job.label, status, ms };
  });
}

/* ------------------------------------------------------------------ */
/* Clipboard                                                          */
/* ------------------------------------------------------------------ */

export async function copyText(text) {
  const value = String(text ?? '');
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = value;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      el.remove();
      return true;
    } catch {
      return false;
    }
  }
}
