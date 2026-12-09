/**
 * WebStudio — a 100% offline, VS Code-style React IDE built into PocketDB.
 *
 * Layout mirrors VS Code:
 *   activity bar │ sidebar (explorer / search / projects / run / database /
 *                settings) │ editor tabs + breadcrumbs + Monaco │ preview group
 *   bottom panel (problems / build output / preview console) and status bar.
 *
 * Everything runs locally: project files live in the PocketDB database,
 * esbuild bundles JSX/TSX on the machine, React UMD is inlined into a
 * sandboxed preview iframe, and a postMessage bridge exposes `window.PocketDB`
 * to the app being built. No CDN, npm installs or network requests.
 */
import {
  Activity, AlertCircle, AlertTriangle, Braces, Check, ChevronDown, ChevronRight,
  ChevronsDownUp, Code, Copy, Database, Download, ExternalLink, FileCode, FilePlus,
  Files, Folder, FolderOpen, FolderPlus, Globe, HardDrive, Info, Keyboard, Palette,
  Pencil, Play, Plus, RefreshCw, RotateCcw, Save, Search, Settings, Terminal, Trash2, Upload, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import '../lib/monacoSetup.js';
import { api } from '../lib/api.js';
import { Button, ConfirmDialog, Modal, Switch } from './ui.jsx';

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

const TEMPLATES = [
  { id: 'blank', label: 'Blank React app', hint: 'App shell + styles' },
  { id: 'dashboard', label: 'Database dashboard', hint: 'Reads data via window.PocketDB' },
  { id: 'playground', label: 'Component playground', hint: 'Interactive components' },
];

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

const extOf = (path = '') => (path.includes('.') ? path.split('.').pop().toLowerCase() : '');
const languageOf = (path = '') => LANG_BY_EXT[extOf(path)] || 'plaintext';
const typeOf = (path = '') => TYPE_BY_EXT[extOf(path)] || 'text';
const baseName = (path = '') => path.split('/').pop();
const dirName = (path = '') => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

function fileVisual(path) {
  const ext = extOf(path);
  if (ext === 'jsx' || ext === 'tsx') return { Icon: FileCode, color: 'text-[#4ec9b0]' };
  if (['js', 'mjs', 'cjs', 'ts'].includes(ext)) return { Icon: FileCode, color: 'text-[#dcdcaa]' };
  if (['css', 'scss', 'less'].includes(ext)) return { Icon: Palette, color: 'text-[#c586c0]' };
  if (ext === 'json') return { Icon: Braces, color: 'text-[#d7ba7d]' };
  if (['html', 'htm'].includes(ext)) return { Icon: Globe, color: 'text-[#e37933]' };
  if (ext === 'md') return { Icon: FileCode, color: 'text-[#519aba]' };
  return { Icon: FileCode, color: 'text-[#9da5b4]' };
}

function makeTree(paths) {
  const root = { dirs: new Map(), files: [] };
  for (const path of paths) {
    const parts = path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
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
      .map((f) => ({ type: 'file', name: f.name, path: f.path })),
  ];
  return walk(root, '');
}

const idleBuild = { status: 'idle', steps: [], errors: [], durationMs: null, details: null };
const STUDIO_TITLE = 'PocketDB Web Studio';

/* ------------------------------------------------------------------ */
/* Dialogs                                                            */
/* ------------------------------------------------------------------ */

function TextPromptDialog({ title, subtitle, label, initialValue = '', placeholder, submitLabel = 'OK', validate, onCancel, onSubmit }) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = value.trim();
    const err = validate?.(trimmed);
    if (err) return setError(err);
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      subtitle={subtitle}
      onClose={onCancel}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !value.trim()}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {label && <label className="mb-1 block text-xs font-medium text-slate-400">{label}</label>}
      <input
        autoFocus
        value={value}
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
        placeholder={placeholder}
        spellCheck={false}
        className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-brand-500"
      />
      {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}
    </Modal>
  );
}

function ProjectFormDialog({ mode, project, onCancel, onSubmit }) {
  const [name, setName] = useState(project?.name || '');
  const [description, setDescription] = useState(project?.description || '');
  const [template, setTemplate] = useState(project?.template || 'blank');
  const [entryPoint, setEntryPoint] = useState(project?.entryPoint || 'src/main.jsx');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const isCreate = mode === 'create';

  const submit = async () => {
    if (!name.trim()) return setError('Project name is required.');
    if (!entryPoint.trim()) return setError('Entry point is required.');
    setBusy(true);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        template,
        entryPoint: entryPoint.trim().replace(/^\/+/, ''),
      });
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isCreate ? 'New web project' : 'Project settings'}
      subtitle="Files, compiler and preview stay 100% offline"
      onClose={onCancel}
      width="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {isCreate ? <><Plus size={13} /> Create project</> : <><Save size={13} /> Save</>}
          </Button>
        </>
      }
    >
      {error && <p className="mb-3 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</p>}
      <div className="space-y-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Project name</label>
          <input
            autoFocus
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Description</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
          />
        </div>
        {isCreate && (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Starter template</label>
            <div className="grid gap-2">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                    template === t.id
                      ? 'border-brand-500 bg-brand-500/10 text-slate-100'
                      : 'border-ink-600 bg-ink-900 text-slate-400 hover:border-ink-500'
                  }`}
                >
                  <span className="text-sm">{t.label}</span>
                  <span className="text-[11px] text-slate-500">{t.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Entry point</label>
          <input
            value={entryPoint}
            onChange={(e) => setEntryPoint(e.target.value)}
            spellCheck={false}
            placeholder="src/main.jsx"
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-brand-500"
          />
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Activity bar                                                       */
/* ------------------------------------------------------------------ */

const ACTIVITIES = [
  { id: 'explorer', icon: Files, label: 'Explorer' },
  { id: 'search', icon: Search, label: 'Search' },
  { id: 'projects', icon: FolderOpen, label: 'Projects' },
  { id: 'run', icon: Play, label: 'Run and Debug' },
  { id: 'database', icon: Database, label: 'Database' },
  { id: 'settings', icon: Settings, label: 'Settings' },
];

function ActivityBar({ view, onChange, onClose }) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center justify-between bg-[#333333] py-1">
      <div className="flex flex-col items-center">
        {ACTIVITIES.map(({ id, icon: Icon, label }) => {
          const active = view === id;
          return (
            <button
              key={id}
              onClick={() => onChange(id)}
              title={label}
              aria-label={label}
              className={`relative flex h-11 w-12 items-center justify-center transition-colors ${
                active ? 'text-white' : 'text-[#9d9d9d] hover:text-white'
              }`}
            >
              {active && <span className="absolute left-0 top-0 h-full w-0.5 bg-[#007acc]" />}
              <Icon size={22} strokeWidth={1.7} />
            </button>
          );
        })}
      </div>
      <button
        onClick={onClose}
        title="Close Web Studio"
        aria-label="Close Web Studio"
        className="flex h-11 w-12 items-center justify-center text-[#9d9d9d] transition-colors hover:text-white"
      >
        <X size={20} strokeWidth={1.7} />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Explorer tree                                                      */
/* ------------------------------------------------------------------ */

function FileTree({ paths, activePath, onOpen, onRename, onDelete, filter, collapseSignal }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  const tree = useMemo(() => makeTree(paths), [paths]);

  useEffect(() => {
    if (!collapseSignal) return;
    const all = [];
    const visit = (nodes) => nodes.forEach((node) => {
      if (node.type === 'dir') { all.push(node.path); visit(node.children); }
    });
    visit(makeTree(paths));
    setCollapsed(new Set(all));
  }, [collapseSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (path) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const matches = useMemo(() => {
    if (!filter) return null;
    const q = filter.toLowerCase();
    return new Set(paths.filter((p) => p.toLowerCase().includes(q)));
  }, [paths, filter]);

  const rows = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        const visible = !matches || node.children.some(function has(n) {
          return n.type === 'file' ? matches.has(n.path) : n.children.some(has);
        });
        if (!visible) continue;
        const open = !collapsed.has(node.path);
        rows.push(
          <div
            key={`d:${node.path}`}
            onClick={() => toggle(node.path)}
            className="group flex h-[22px] cursor-pointer items-center gap-1 pr-2 text-[13px] text-[#cccccc] hover:bg-[#2a2d2e]"
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            {open ? <ChevronDown size={14} className="shrink-0 text-[#cccccc]" /> : <ChevronRight size={14} className="shrink-0 text-[#cccccc]" />}
            {open ? <FolderOpen size={14} className="shrink-0 text-[#dcb67a]" /> : <Folder size={14} className="shrink-0 text-[#dcb67a]" />}
            <span className="truncate">{node.name}</span>
          </div>
        );
        if (open) walk(node.children, depth + 1);
      } else {
        if (matches && !matches.has(node.path)) continue;
        const { Icon, color } = fileVisual(node.path);
        const active = node.path === activePath;
        rows.push(
          <div
            key={`f:${node.path}`}
            onClick={() => onOpen(node.path)}
            className={`group flex h-[22px] cursor-pointer items-center gap-1.5 pr-1 text-[13px] ${
              active ? 'bg-[#37373d] text-white' : 'text-[#cccccc] hover:bg-[#2a2d2e]'
            }`}
            style={{ paddingLeft: 8 + depth * 12 + 16 }}
            title={node.path}
          >
            <Icon size={14} className={`shrink-0 ${color}`} />
            <span className="truncate">{node.name}</span>
            <span className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
              <button
                onClick={(e) => { e.stopPropagation(); onRename(node.path); }}
                title="Rename file"
                className="rounded p-0.5 text-[#9d9d9d] hover:bg-[#454545] hover:text-white"
              >
                <Pencil size={12} />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); onDelete(node.path); }}
                title="Delete file"
                className="rounded p-0.5 text-[#9d9d9d] hover:bg-[#454545] hover:text-[#f48771]"
              >
                <Trash2 size={12} />
              </button>
            </span>
          </div>
        );
      }
    }
  };
  walk(tree, 0);

  if (rows.length === 0) {
    return <p className="px-4 py-6 text-center text-xs text-[#8a8a8a]">No matching files.</p>;
  }
  return <div className="py-1">{rows}</div>;
}

/* ------------------------------------------------------------------ */
/* Sidebar panels                                                     */
/* ------------------------------------------------------------------ */

function SidebarHeader({ title, children }) {
  return (
    <div className="flex h-[35px] shrink-0 items-center justify-between pl-4 pr-1.5 text-[11px] uppercase tracking-wider text-[#bbbbbb]">
      <span>{title}</span>
      <div className="flex items-center gap-0.5">{children}</div>
    </div>
  );
}

const sideBtn = 'rounded p-1 text-[#9d9d9d] transition-colors hover:bg-[#3c3c3c] hover:text-white';

function ExplorerPanel({ project, files, activePath, onOpen, onNewFile, onRename, onDelete, onRefresh }) {
  const [filter, setFilter] = useState('');
  const [collapseSignal, setCollapseSignal] = useState(0);
  const paths = Object.keys(files);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarHeader title="Explorer">
        <button className={sideBtn} title="New file" aria-label="New file" onClick={onNewFile}><FilePlus size={14} /></button>
        <button className={sideBtn} title="Refresh files" aria-label="Refresh files" onClick={onRefresh}><RefreshCw size={14} /></button>
        <button className={sideBtn} title="Collapse folders" aria-label="Collapse folders" onClick={() => setCollapseSignal((n) => n + 1)}><ChevronsDownUp size={14} /></button>
      </SidebarHeader>
      <div className="px-3 pb-2">
        <div className="flex items-center gap-1.5 rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1 focus-within:border-[#007fd4]">
          <Search size={12} className="shrink-0 text-[#9d9d9d]" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter files…"
            className="w-full min-w-0 bg-transparent text-xs text-[#cccccc] outline-none placeholder:text-[#8a8a8a]"
          />
          {filter && <button onClick={() => setFilter('')} className="text-[#9d9d9d] hover:text-white"><X size={12} /></button>}
        </div>
      </div>
      <div className="px-4 pb-1 text-[11px] font-bold uppercase tracking-wide text-[#bbbbbb]">
        {project ? project.name : 'No project'}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <FileTree
          paths={paths}
          activePath={activePath}
          onOpen={onOpen}
          onRename={onRename}
          onDelete={onDelete}
          filter={filter}
          collapseSignal={collapseSignal}
        />
      </div>
      <div className="shrink-0 border-t border-[#3c3c3c] px-3 py-2 text-[11px] text-[#8a8a8a]">
        {paths.length} file{paths.length === 1 ? '' : 's'} · {project?.entryPoint || 'no entry point'}
      </div>
    </div>
  );
}

function SearchPanel({ files, query, onQuery, results, onOpen }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarHeader title="Search" />
      <div className="px-3 pb-2">
        <div className="flex items-center gap-1.5 rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1 focus-within:border-[#007fd4]">
          <Search size={12} className="shrink-0 text-[#9d9d9d]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Search in project files…"
            className="w-full min-w-0 bg-transparent text-xs text-[#cccccc] outline-none placeholder:text-[#8a8a8a]"
          />
          {query && <button onClick={() => onQuery('')} className="text-[#9d9d9d] hover:text-white"><X size={12} /></button>}
        </div>
        {query.trim() && (
          <p className="mt-2 text-[11px] text-[#8a8a8a]">
            {results.length === 0 ? 'No results' : `${results.reduce((n, r) => n + r.matches.length, 0)} match(es) in ${results.length} file(s)`}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {results.map((r) => (
          <div key={r.path} className="mb-1">
            <button
              onClick={() => onOpen(r.path, r.matches[0]?.line)}
              className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-[12px] text-[#cccccc] hover:bg-[#2a2d2e]"
              title={r.path}
            >
              <FileCode size={12} className="shrink-0 text-[#4ec9b0]" />
              <span className="truncate">{baseName(r.path)}</span>
              <span className="truncate text-[10px] text-[#8a8a8a]">{dirName(r.path)}</span>
              <span className="ml-auto shrink-0 rounded-full bg-[#4d4d4d] px-1.5 text-[10px] text-[#cccccc]">{r.matches.length}</span>
            </button>
            {r.matches.map((m) => (
              <button
                key={m.line}
                onClick={() => onOpen(r.path, m.line)}
                className="block w-full truncate px-7 py-0.5 text-left font-mono text-[11px] text-[#9d9d9d] hover:bg-[#2a2d2e] hover:text-white"
                title={`Line ${m.line}: ${m.text}`}
              >
                <span className="mr-2 text-[#6a6a6a]">{m.line}</span>{m.text}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function ProjectsPanel({ projects, activeProjectId, onOpenProject, onNewProject, onImport, onDuplicate, onExport, onDelete, offline }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarHeader title="Projects">
        <button className={sideBtn} title="New project" aria-label="New project" onClick={onNewProject}><Plus size={14} /></button>
        <button className={sideBtn} title="Import project JSON" aria-label="Import project" onClick={onImport}><Upload size={14} /></button>
        <button className={sideBtn} title="Refresh" aria-label="Refresh projects" onClick={() => onOpenProject(null)}><RefreshCw size={14} /></button>
      </SidebarHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {projects.length === 0 && (
          <div className="px-2 py-6 text-center text-xs text-[#8a8a8a]">
            No projects yet.
            <button onClick={onNewProject} className="mt-2 block w-full rounded bg-[#0e639c] px-2 py-1.5 text-xs text-white hover:bg-[#1177bb]">
              Create your first project
            </button>
          </div>
        )}
        {projects.map((p) => {
          const active = p.id === activeProjectId;
          return (
            <div
              key={p.id}
              className={`group mb-0.5 rounded px-2 py-1.5 ${active ? 'bg-[#37373d]' : 'hover:bg-[#2a2d2e]'}`}
            >
              <button onClick={() => onOpenProject(p.id)} className="flex w-full items-start gap-1.5 text-left">
                <Code size={13} className={`mt-0.5 shrink-0 ${active ? 'text-[#4ec9b0]' : 'text-[#9d9d9d]'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[13px] ${active ? 'text-white' : 'text-[#cccccc]'}`}>{p.name}</span>
                  <span className="block truncate text-[10px] text-[#8a8a8a]">
                    {p.template} · {p.dataCollection || 'sample-data'} · {new Date(p.updatedAt).toLocaleDateString()}
                  </span>
                </span>
              </button>
              <div className="mt-1 flex items-center gap-0.5 pl-5 opacity-0 transition-opacity group-hover:opacity-100">
                <button className={sideBtn} title="Duplicate project" onClick={() => onDuplicate(p)}><Copy size={12} /></button>
                <button className={sideBtn} title="Export project JSON" onClick={() => onExport(p)}><Download size={12} /></button>
                <button className={`${sideBtn} hover:text-[#f48771]`} title="Delete project" onClick={() => onDelete(p)}><Trash2 size={12} /></button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="shrink-0 border-t border-[#3c3c3c] px-3 py-2 text-[10px] text-[#8a8a8a]">
        {offline ? 'Offline workspace · stored in PocketDB' : 'Connected workspace'}
      </div>
    </div>
  );
}

function RunPanel({ project, build, isBuilding, onRun, onShowOutput, device, onDevice, previewVisible, onTogglePreview, history }) {
  const statusColor = build.status === 'ok' ? 'text-[#89d185]' : build.status === 'error' ? 'text-[#f48771]' : 'text-[#9d9d9d]';
  const statusText = isBuilding ? 'Building…' : build.status === 'ok' ? `Succeeded in ${build.durationMs} ms` : build.status === 'error' ? 'Build failed' : 'Not built yet';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SidebarHeader title="Run and Debug" />
      <div className="space-y-3 px-3 pb-3">
        <button
          onClick={onRun}
          disabled={!project || isBuilding}
          className="flex w-full items-center justify-center gap-2 rounded bg-[#0e639c] px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1177bb] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isBuilding ? <Activity size={15} className="animate-spin" /> : <Play size={15} />}
          {isBuilding ? 'Building…' : 'Run project'}
          <span className="ml-1 rounded border border-white/25 px-1 text-[10px] font-normal opacity-80">Ctrl+Enter</span>
        </button>
        <div className={`flex items-center gap-1.5 text-[11px] ${statusColor}`}>
          {build.status === 'ok' ? <Check size={13} /> : build.status === 'error' ? <AlertCircle size={13} /> : <Info size={13} />}
          {statusText}
        </div>

        <div>
          <p className="mb-1 text-[11px] uppercase tracking-wide text-[#bbbbbb]">Preview device</p>
          <div className="grid grid-cols-3 gap-1">
            {[
              { id: 'responsive', label: 'Full' },
              { id: 'tablet', label: 'Tablet' },
              { id: 'phone', label: 'Phone' },
            ].map((d) => (
              <button
                key={d.id}
                onClick={() => onDevice(d.id)}
                className={`rounded border px-1 py-1 text-[11px] ${
                  device === d.id
                    ? 'border-[#007acc] bg-[#04395e] text-white'
                    : 'border-[#3c3c3c] text-[#9d9d9d] hover:bg-[#2a2d2e]'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
          <button onClick={onTogglePreview} className="mt-2 flex w-full items-center justify-between rounded px-1 py-1 text-[11px] text-[#cccccc] hover:bg-[#2a2d2e]">
            <span>Preview panel</span>
            <span className={previewVisible ? 'text-[#89d185]' : 'text-[#8a8a8a]'}>{previewVisible ? 'Shown' : 'Hidden'}</span>
          </button>
        </div>

        <div>
          <button onClick={onShowOutput} className="mb-1 flex w-full items-center justify-between text-[11px] uppercase tracking-wide text-[#bbbbbb] hover:text-white">
            <span>Build pipeline</span>
            <ExternalLink size={11} />
          </button>
          <div className="space-y-1">
            {(build.steps.length ? build.steps : []).map((step, i) => (
              <div key={`${step.stage}-${i}`} className="flex items-start gap-1.5 text-[11px]">
                <span className={`mt-0.5 shrink-0 ${step.status === 'ok' ? 'text-[#89d185]' : 'text-[#f48771]'}`}>
                  {step.status === 'ok' ? <Check size={11} /> : <X size={11} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="text-[#cccccc]">{step.stage}</span>
                  <span className="block truncate text-[10px] text-[#8a8a8a]" title={step.output}>{step.output}</span>
                </span>
                {typeof step.durationMs === 'number' && <span className="shrink-0 text-[10px] text-[#6a6a6a]">{step.durationMs}ms</span>}
              </div>
            ))}
            {!build.steps.length && <p className="text-[11px] text-[#8a8a8a]">Run the project to see build stages.</p>}
          </div>
        </div>

        {history.length > 0 && (
          <div>
            <p className="mb-1 text-[11px] uppercase tracking-wide text-[#bbbbbb]">Recent builds</p>
            <div className="space-y-0.5">
              {history.slice(0, 8).map((log, i) => (
                <div key={`${log._id || i}`} className="flex items-center gap-1.5 text-[10px] text-[#8a8a8a]">
                  <span className={log.status === 'ok' ? 'text-[#89d185]' : 'text-[#f48771]'}>{log.status === 'ok' ? '✓' : '✗'}</span>
                  <span className="w-14 shrink-0 text-[#cccccc]">{log.stage}</span>
                  <span className="truncate">{log.output}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DatabasePanel({ db, project, collections, onPatch, onRefresh, onRun }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SidebarHeader title="Database">
        <button className={sideBtn} title="Refresh collections" aria-label="Refresh collections" onClick={onRefresh}><RefreshCw size={14} /></button>
      </SidebarHeader>
      <div className="space-y-4 px-3 pb-4">
        <div className="rounded border border-[#3c3c3c] bg-[#252526] p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-[#9d9d9d]">
            <HardDrive size={12} /> active database
          </div>
          <p className="mt-1 truncate font-mono text-xs text-[#cccccc]">{db || '—'}</p>
        </div>

        <div>
          <p className="mb-1 text-[11px] uppercase tracking-wide text-[#bbbbbb]">Data collection</p>
          <select
            value={project?.dataCollection || 'sample-data'}
            onChange={(e) => onPatch({ dataCollection: e.target.value })}
            className="w-full rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1.5 text-xs text-[#cccccc] outline-none focus:border-[#007fd4]"
          >
            <option value="sample-data">sample-data</option>
            {collections.filter((c) => c.name !== 'sample-data').map((c) => (
              <option key={c.name} value={c.name}>{c.name}</option>
            ))}
            {project?.dataCollection && !collections.some((c) => c.name === project.dataCollection) && project.dataCollection !== 'sample-data' && (
              <option value={project.dataCollection}>{project.dataCollection} (missing)</option>
            )}
          </select>
          <p className="mt-1 text-[10px] leading-relaxed text-[#8a8a8a]">
            Exposed as <code className="text-[#d7ba7d]">window.PocketDB.find()</code> inside the preview.
          </p>
        </div>

        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs text-[#cccccc]">Allow writes</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-[#8a8a8a]">
              Enables <code className="text-[#d7ba7d]">PocketDB.insert()</code> from the preview. Off by default.
            </p>
          </div>
          <Switch
            on={Boolean(project?.allowWrites)}
            onToggle={() => onPatch({ allowWrites: !project?.allowWrites })}
            label="Allow preview writes"
          />
        </div>

        <div>
          <p className="mb-1 text-[11px] uppercase tracking-wide text-[#bbbbbb]">Collections</p>
          <div className="space-y-0.5">
            {collections.length === 0 && <p className="text-[11px] text-[#8a8a8a]">No collections in this database.</p>}
            {collections.map((c) => (
              <div key={c.name} className="flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] hover:bg-[#2a2d2e]">
                <Database size={11} className="shrink-0 text-[#9d9d9d]" />
                <span className={`truncate ${c.name === project?.dataCollection ? 'text-[#4ec9b0]' : 'text-[#cccccc]'}`}>{c.name}</span>
                <span className="ml-auto shrink-0 text-[10px] text-[#6a6a6a]">{c.count ?? '—'}</span>
              </div>
            ))}
          </div>
        </div>

        <button onClick={onRun} className="w-full rounded border border-[#3c3c3c] px-2 py-1.5 text-[11px] text-[#cccccc] hover:bg-[#2a2d2e]">
          Rebuild preview with this data
        </button>
      </div>
    </div>
  );
}

function SettingsPanel({ project, onSave, onDeleteProject, version }) {
  const [name, setName] = useState(project?.name || '');
  const [description, setDescription] = useState(project?.description || '');
  const [entryPoint, setEntryPoint] = useState(project?.entryPoint || '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(project?.name || '');
    setDescription(project?.description || '');
    setEntryPoint(project?.entryPoint || '');
  }, [project?.id, project?.name, project?.description, project?.entryPoint]);

  const save = async () => {
    setBusy(true);
    try {
      await onSave({ name: name.trim(), description: description.trim(), entryPoint: entryPoint.trim() });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SidebarHeader title="Project Settings" />
      <div className="space-y-3 px-3 pb-4">
        <div>
          <label className="mb-1 block text-[11px] uppercase tracking-wide text-[#bbbbbb]">Project name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1.5 text-xs text-[#cccccc] outline-none focus:border-[#007fd4]" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] uppercase tracking-wide text-[#bbbbbb]">Description</label>
          <input value={description} onChange={(e) => setDescription(e.target.value)} className="w-full rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1.5 text-xs text-[#cccccc] outline-none focus:border-[#007fd4]" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] uppercase tracking-wide text-[#bbbbbb]">Entry point</label>
          <input value={entryPoint} onChange={(e) => setEntryPoint(e.target.value)} spellCheck={false} className="w-full rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1.5 font-mono text-xs text-[#cccccc] outline-none focus:border-[#007fd4]" />
        </div>
        <button
          onClick={save}
          disabled={busy || !project || !name.trim()}
          className="w-full rounded bg-[#0e639c] px-2 py-1.5 text-xs text-white hover:bg-[#1177bb] disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save project settings'}
        </button>

        <div className="rounded border border-[#3c3c3c] bg-[#252526] p-2.5">
          <p className="flex items-center gap-1 text-[11px] text-[#9d9d9d]"><Info size={11} /> About this studio</p>
          <p className="mt-1 text-[10px] leading-relaxed text-[#8a8a8a]">
            PocketDB {version || ''} · offline compiler. React + ReactDOM UMD are inlined into the
            sandboxed preview; imports resolve against project files only.
          </p>
        </div>

        <button
          onClick={onDeleteProject}
          disabled={!project}
          className="flex w-full items-center justify-center gap-1.5 rounded border border-[#f48771]/40 px-2 py-1.5 text-xs text-[#f48771] hover:bg-[#f48771]/10 disabled:opacity-40"
        >
          <Trash2 size={12} /> Delete project
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Editor chrome                                                      */
/* ------------------------------------------------------------------ */

function TabBar({ paths, activePath, dirtyPaths, onOpen, onClose }) {
  return (
    <div className="flex h-[35px] shrink-0 items-stretch overflow-x-auto bg-[#252526]">
      {paths.map((path) => {
        const active = path === activePath;
        const isDirty = dirtyPaths.has(path);
        const { Icon, color } = fileVisual(path);
        return (
          <div
            key={path}
            className={`group relative flex min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-[#1e1e1e] pl-3 pr-2 text-[12px] ${
              active ? 'bg-[#1e1e1e] text-white' : 'bg-[#2d2d2d] text-[#9d9d9d] hover:bg-[#2a2d2e]'
            }`}
            onClick={() => onOpen(path)}
            title={path}
          >
            {active && <span className="absolute inset-x-0 top-0 h-0.5 bg-[#007acc]" />}
            <Icon size={13} className={`shrink-0 ${color}`} />
            <span className="max-w-[160px] truncate">{baseName(path)}</span>
            <button
              onClick={(e) => { e.stopPropagation(); onClose(path); }}
              className={`ml-0.5 rounded p-0.5 hover:bg-[#454545] ${isDirty ? 'text-[#e8e8e8]' : 'text-transparent group-hover:text-[#cccccc]'}`}
              title={isDirty ? `Close ${baseName(path)} (unsaved changes)` : `Close ${baseName(path)}`}
            >
              {isDirty ? <span className="block h-2 w-2 rounded-full bg-current" /> : <X size={12} />}
            </button>
          </div>
        );
      })}
      <div className="flex-1 bg-[#252526]" />
    </div>
  );
}

function Breadcrumbs({ projectName, path }) {
  if (!path) return null;
  const parts = path.split('/');
  return (
    <div className="flex h-[22px] shrink-0 items-center gap-0.5 overflow-hidden border-b border-[#2a2a2a] bg-[#1e1e1e] px-3 text-[11px] text-[#9d9d9d]">
      <span className="truncate">{projectName}</span>
      {parts.map((part, i) => (
        <span key={`${part}-${i}`} className="flex min-w-0 items-center gap-0.5">
          <ChevronRight size={11} className="shrink-0 text-[#6a6a6a]" />
          <span className={`truncate ${i === parts.length - 1 ? 'text-[#cccccc]' : ''}`}>{part}</span>
        </span>
      ))}
    </div>
  );
}

function WelcomeView({ hasProject, projectName, onNewProject, onRun, onNewFile, onPalette, onOpenProjects }) {
  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto bg-[#1e1e1e] px-8 py-10">
      <div className="w-full max-w-xl">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#0e639c]">
            <Code size={26} className="text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-light text-[#e8e8e8]">PocketDB Web Studio</h1>
            <p className="text-sm text-[#9d9d9d]">Offline React development, backed by your database.</p>
          </div>
        </div>

        {hasProject ? (
          <>
            <p className="mb-3 text-xs uppercase tracking-wider text-[#8a8a8a]">Start</p>
            <div className="mb-8 space-y-1">
              <WelcomeAction icon={FilePlus} label="New file" hint="" onClick={onNewFile} />
              <WelcomeAction icon={Play} label="Run project" hint="Ctrl+Enter" onClick={onRun} />
              <WelcomeAction icon={Keyboard} label="Command palette" hint="Ctrl+Shift+P" onClick={onPalette} />
              <WelcomeAction icon={FolderOpen} label="Open project" hint="" onClick={onOpenProjects} />
            </div>
            <p className="mb-3 text-xs uppercase tracking-wider text-[#8a8a8a]">Project</p>
            <p className="text-sm text-[#cccccc]">{projectName}</p>
            <p className="mt-1 text-xs text-[#8a8a8a]">Pick a file in the Explorer to start editing.</p>
          </>
        ) : (
          <div className="rounded-lg border border-[#3c3c3c] bg-[#252526] p-6 text-center">
            <p className="mb-4 text-sm text-[#cccccc]">No web project selected. Create one to start building React apps offline.</p>
            <button onClick={onNewProject} className="rounded bg-[#0e639c] px-4 py-2 text-sm text-white hover:bg-[#1177bb]">
              <Plus size={14} className="mr-1 inline" /> New web project
            </button>
          </div>
        )}

        <div className="mt-10 grid grid-cols-2 gap-x-8 gap-y-2 border-t border-[#2a2a2a] pt-5 text-[11px] text-[#8a8a8a]">
          <span>Save file <kbd className="ml-1 text-[#cccccc]">Ctrl+S</kbd></span>
          <span>Run build <kbd className="ml-1 text-[#cccccc]">Ctrl+Enter</kbd></span>
          <span>Quick open <kbd className="ml-1 text-[#cccccc]">Ctrl+P</kbd></span>
          <span>Command palette <kbd className="ml-1 text-[#cccccc]">Ctrl+Shift+P</kbd></span>
          <span>Toggle panel <kbd className="ml-1 text-[#cccccc]">Ctrl+`</kbd></span>
          <span>Close studio <kbd className="ml-1 text-[#cccccc]">Alt+8</kbd></span>
        </div>
      </div>
    </div>
  );
}

function WelcomeAction({ icon: Icon, label, hint, onClick }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[13px] text-[#cccccc] hover:bg-[#2a2d2e] hover:text-white">
      <Icon size={14} className="text-[#4ec9b0]" />
      <span>{label}</span>
      {hint && <span className="ml-auto text-[11px] text-[#8a8a8a]">{hint}</span>}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Preview                                                            */
/* ------------------------------------------------------------------ */

const DEVICE_WIDTH = { responsive: '100%', tablet: 768, phone: 390 };

function PreviewPane({ url, build, isBuilding, device, onRun, onReload, onClose, iframeRef }) {
  const width = DEVICE_WIDTH[device] || '100%';
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#1e1e1e]">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-[#2a2a2a] bg-[#252526] px-2">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#bbbbbb]">
          <Globe size={12} /> Preview
          {isBuilding && <Activity size={11} className="animate-spin text-[#4ec9b0]" />}
        </div>
        <div className="flex items-center gap-0.5">
          <button className={sideBtn} title="Reload preview" aria-label="Reload preview" onClick={onReload} disabled={!url}><RotateCcw size={13} /></button>
          <button className={sideBtn} title="Hide preview" aria-label="Hide preview" onClick={onClose}><X size={14} /></button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-[#2d2d2d] p-2">
        {url ? (
          <div className="h-full overflow-hidden border border-[#3c3c3c] bg-white shadow-2xl" style={{ width, maxWidth: '100%' }}>
            <iframe
              ref={iframeRef}
              src={url}
              title="Web Studio preview"
              className="h-full w-full border-0 bg-white"
              sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#252526]">
              <Play size={20} className="text-[#4ec9b0]" />
            </div>
            <p className="text-sm text-[#cccccc]">{build.status === 'error' ? 'Build failed — fix the problems, then run again.' : 'No preview yet'}</p>
            <p className="mt-1 text-xs text-[#8a8a8a]">Run the project to build and mount the app.</p>
            <button onClick={onRun} disabled={isBuilding} className="mt-4 rounded bg-[#0e639c] px-3 py-1.5 text-xs text-white hover:bg-[#1177bb] disabled:opacity-40">
              {isBuilding ? 'Building…' : 'Run project'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Bottom panel                                                       */
/* ------------------------------------------------------------------ */

function BottomPanel({ tab, onTab, problems, build, consoleLogs, onClearConsole, onOpenProblem, onCollapse, height, onStartResize }) {
  const tabs = [
    { id: 'problems', label: `Problems${problems.length ? ` (${problems.length})` : ''}` },
    { id: 'output', label: 'Build Output' },
    { id: 'console', label: `Preview Console${consoleLogs.length ? ` (${consoleLogs.length})` : ''}` },
  ];

  return (
    <div className="flex shrink-0 flex-col border-t border-[#2a2a2a] bg-[#1e1e1e]" style={{ height }}>
      <div className="flex shrink-0 items-center justify-between border-b border-[#2a2a2a] pl-2 pr-1" onMouseDown={onStartResize}>
        <div className="flex items-stretch gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => onTab(t.id)}
              onMouseDown={(e) => e.stopPropagation()}
              className={`relative px-2 py-1.5 text-[11px] uppercase tracking-wide ${
                tab === t.id ? 'text-white' : 'text-[#9d9d9d] hover:text-[#cccccc]'
              }`}
            >
              {t.label}
              {tab === t.id && <span className="absolute inset-x-1 bottom-0 h-px bg-[#007acc]" />}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-0.5">
          {tab === 'console' && (
            <button className={sideBtn} title="Clear console" onClick={onClearConsole}><Trash2 size={13} /></button>
          )}
          <button className={sideBtn} title="Collapse panel" onClick={onCollapse}><ChevronDown size={14} /></button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto font-mono text-[11px]">
        {tab === 'problems' && (
          problems.length === 0 ? (
            <p className="px-3 py-4 text-[#8a8a8a]">No problems detected. Run a build to check your project.</p>
          ) : (
            <div className="py-1">
              {problems.map((p, i) => (
                <button
                  key={`${p.file || 'build'}-${p.line || 0}-${i}`}
                  onClick={() => onOpenProblem(p)}
                  className="flex w-full items-start gap-2 px-3 py-1 text-left hover:bg-[#2a2d2e]"
                >
                  <AlertCircle size={12} className="mt-0.5 shrink-0 text-[#f48771]" />
                  <span className="min-w-0 flex-1 text-[#cccccc]">{p.text}</span>
                  <span className="shrink-0 text-[10px] text-[#8a8a8a]">
                    {p.file ? `${p.file}${p.line ? `:${p.line}${p.column ? `:${p.column}` : ''}` : ''}` : p.stage || 'build'}
                  </span>
                </button>
              ))}
            </div>
          )
        )}

        {tab === 'output' && (
          <div className="px-3 py-2">
            {build.steps.length === 0 ? (
              <p className="text-[#8a8a8a]">No build output yet. Press Ctrl+Enter or click Run.</p>
            ) : (
              <div className="space-y-1">
                {build.steps.map((s, i) => (
                  <div key={`${s.stage}-${i}`} className="flex items-start gap-2">
                    <span className={`w-3 shrink-0 ${s.status === 'ok' ? 'text-[#89d185]' : 'text-[#f48771]'}`}>{s.status === 'ok' ? '✓' : '✗'}</span>
                    <span className="w-16 shrink-0 text-[#4ec9b0]">{s.stage}</span>
                    <span className="min-w-0 flex-1 text-[#cccccc]">{s.output}</span>
                    <span className="shrink-0 text-[#6a6a6a]">{s.durationMs}ms</span>
                  </div>
                ))}
                {build.status === 'ok' && build.details && (
                  <div className="mt-2 border-t border-[#2a2a2a] pt-2 text-[#8a8a8a]">
                    modules {build.details.modules} · JS {(build.details.jsBytes / 1024).toFixed(1)} KB · CSS {(build.details.cssBytes / 1024).toFixed(1)} KB · document {(build.details.htmlBytes / 1024).toFixed(0)} KB
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'console' && (
          consoleLogs.length === 0 ? (
            <p className="px-3 py-4 text-[#8a8a8a]">Preview console is empty. console.log() output and runtime errors appear here.</p>
          ) : (
            <div className="py-1">
              {consoleLogs.map((entry, i) => (
                <div key={i} className={`flex gap-2 px-3 py-0.5 ${
                  entry.level === 'error' ? 'text-[#f48771]' : entry.level === 'warn' ? 'text-[#cca700]' : entry.level === 'info' ? 'text-[#75beff]' : 'text-[#cccccc]'
                }`}>
                  <span className="shrink-0 text-[#6a6a6a]">{entry.level === 'error' ? '✗' : entry.level === 'warn' ? '⚠' : '›'}</span>
                  <span className="whitespace-pre-wrap break-all">{entry.text}</span>
                </div>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Status bar                                                         */
/* ------------------------------------------------------------------ */

function StatusBar({ db, project, problems, build, isBuilding, cursor, previewVisible, onShowProblems, onShowOutput, onRun }) {
  return (
    <div className="flex h-[24px] shrink-0 items-center justify-between bg-[#007acc] px-2 text-[11px] text-white">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex items-center gap-1 font-medium"><Code size={12} /> Web Studio</span>
        <span className="truncate opacity-90">{project?.name || 'No project'}</span>
        <span className="hidden truncate opacity-80 sm:inline">{db}</span>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <button onClick={onRun} disabled={isBuilding} className="hidden items-center gap-1 hover:bg-white/20 disabled:opacity-60 sm:flex">
          {isBuilding ? <Activity size={11} className="animate-spin" /> : <Play size={11} />} {isBuilding ? 'Building' : build.status === 'ok' ? `Built ${build.durationMs}ms` : 'Run'}
        </button>
        <button onClick={onShowProblems} className="flex items-center gap-1 hover:bg-white/20">
          <AlertTriangle size={11} /> {problems.length}
        </button>
        <button onClick={onShowOutput} className="hidden items-center gap-1 hover:bg-white/20 md:flex">
          <Terminal size={11} /> output
        </button>
        <span className="hidden opacity-90 lg:inline">Ln {cursor.line}, Col {cursor.column}</span>
        <span className="hidden opacity-90 lg:inline">Spaces: 2</span>
        <span className="hidden opacity-90 md:inline">UTF-8</span>
        <span className="hidden items-center gap-1 opacity-90 sm:flex">{previewVisible ? 'Preview on' : 'Preview off'}</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#89d185]" /> Offline</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Command palette / quick open                                       */
/* ------------------------------------------------------------------ */

function StudioPalette({ mode, items, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 60);
    return items
      .filter((item) => `${item.label} ${item.detail || ''}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [items, query]);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setIndex(0); }, [query]);

  const run = (item) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(filtered.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(filtered[index]); }
  };

  return (
    <div className="fixed inset-0 z-[55] flex justify-center bg-black/40 pt-16" onMouseDown={onClose}>
      <div
        className="h-fit w-[600px] max-w-[92vw] overflow-hidden rounded-md border border-[#454545] bg-[#252526] shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[#3c3c3c] px-3 py-2">
          {mode === 'files' ? <Files size={14} className="shrink-0 text-[#9d9d9d]" /> : <ChevronRight size={14} className="shrink-0 text-[#9d9d9d]" />}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={mode === 'files' ? 'Search files by name…' : 'Type a command…'}
            className="w-full bg-transparent text-sm text-[#cccccc] outline-none placeholder:text-[#8a8a8a]"
          />
          <kbd className="shrink-0 rounded border border-[#454545] px-1 text-[10px] text-[#8a8a8a]">esc</kbd>
        </div>
        <div className="max-h-[380px] overflow-y-auto py-1">
          {filtered.length === 0 && <p className="px-3 py-4 text-xs text-[#8a8a8a]">No matches.</p>}
          {filtered.map((item, i) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(item)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] ${
                  i === index ? 'bg-[#04395e] text-white' : 'text-[#cccccc]'
                }`}
              >
                {Icon && <Icon size={13} className="shrink-0 text-[#4ec9b0]" />}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.detail && <span className="shrink-0 text-[10px] text-[#9d9d9d]">{item.detail}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main WebStudio                                                     */
/* ------------------------------------------------------------------ */

export default function WebStudio({ db, onClose }) {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [files, setFiles] = useState({});
  const [saved, setSaved] = useState({});
  const [openPaths, setOpenPaths] = useState([]);
  const [activePath, setActivePath] = useState(null);
  const [view, setView] = useState('explorer');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [bottomOpen, setBottomOpen] = useState(true);
  const [bottomTab, setBottomTab] = useState('output');
  const [bottomHeight, setBottomHeight] = useState(200);
  const [previewVisible, setPreviewVisible] = useState(true);
  const [previewPct, setPreviewPct] = useState(42);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [device, setDevice] = useState('responsive');
  const [build, setBuild] = useState(idleBuild);
  const [problems, setProblems] = useState([]);
  const [history, setHistory] = useState([]);
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [isBuilding, setIsBuilding] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [searchQuery, setSearchQuery] = useState('');
  const [collections, setCollections] = useState([]);
  const [palette, setPalette] = useState(null); // 'commands' | 'files'
  const [dialog, setDialog] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [toast, setToast] = useState(null);
  const [reveal, setReveal] = useState(null);
  const [version, setVersion] = useState('');

  const editorRef = useRef(null);
  const iframeRef = useRef(null);
  const previewUrlRef = useRef(null);
  const buildTokenRef = useRef(0);
  const toastTimerRef = useRef(null);
  const rowRef = useRef(null);
  const projectRef = useRef(null);
  const filesRef = useRef({});
  const savedRef = useRef({});
  const activeProjectIdRef = useRef(null);

  projectRef.current = project;
  filesRef.current = files;
  savedRef.current = saved;
  activeProjectIdRef.current = activeProjectId;

  /* ------------------------------ toasts --------------------------- */
  const showToast = useCallback((text, kind = 'info') => {
    setToast({ text, kind });
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4200);
  }, []);

  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

  useEffect(() => {
    api.appVersion().then(setVersion).catch(() => {});
  }, []);

  /* ---------------------------- URL cleanup ------------------------ */
  const clearPreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
  }, []);

  /* ---------------------------- project IO ------------------------- */
  const applyProject = useCallback((proj, resetTabs = false) => {
    const map = Object.fromEntries((proj.files || []).map((f) => [f.path, f.content]));
    setProject(proj);
    setFiles(map);
    setSaved(map);
    if (resetTabs) {
      const entry = proj.entryPoint && map[proj.entryPoint] !== undefined ? proj.entryPoint : proj.files?.[0]?.path;
      setOpenPaths(entry ? [entry] : []);
      setActivePath(entry || null);
      setProblems([]);
      setBuild(idleBuild);
    } else {
      setOpenPaths((prev) => {
        const kept = prev.filter((p) => map[p] !== undefined);
        return kept.length ? kept : (proj.files?.[0]?.path ? [proj.files[0].path] : []);
      });
      setActivePath((prev) => (prev && map[prev] !== undefined ? prev : proj.files?.[0]?.path || null));
    }
  }, []);

  const saveAllDirty = useCallback(async (projectId) => {
    if (!projectId) return;
    const currentFiles = filesRef.current;
    const currentSaved = savedRef.current;
    const dirtyPaths = Object.keys(currentFiles).filter((p) => currentFiles[p] !== currentSaved[p]);
    for (const p of dirtyPaths) {
      await api.webFileWrite(db, projectId, p, currentFiles[p], typeOf(p));
    }
    if (dirtyPaths.length) {
      setSaved((prev) => {
        const next = { ...prev };
        dirtyPaths.forEach((p) => { next[p] = currentFiles[p]; });
        return next;
      });
    }
  }, [db]);

  const runBuild = useCallback(async (projectId = activeProjectIdRef.current, { silent = false } = {}) => {
    if (!projectId) return;
    const token = ++buildTokenRef.current;
    setIsBuilding(true);
    setBuild((prev) => ({ ...prev, status: 'running' }));
    setBottomTab('output');
    setBottomOpen(true);
    try {
      if (projectId === activeProjectIdRef.current) await saveAllDirty(projectId);
      const res = await api.webBuildRun(db, projectId);
      if (buildTokenRef.current !== token) return;

      if (res.ok) {
        const blob = new Blob([res.html], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setPreviewVisible(true);
        setProblems([]);
        setBuild({ status: 'ok', steps: res.steps || [], errors: [], durationMs: res.durationMs, details: res.details || null });
        setConsoleLogs([]);
        if (!silent) showToast(`Build succeeded in ${res.durationMs} ms`, 'ok');
      } else {
        setProblems(res.errors || []);
        setBuild({ status: 'error', steps: res.steps || [], errors: res.errors || [], durationMs: res.durationMs, details: null });
        setBottomOpen(true);
        setBottomTab('problems');
        showToast(res.message || 'Build failed', 'error');
      }
      const logs = await api.webBuildLogs(db, projectId, 40).catch(() => []);
      if (buildTokenRef.current === token) setHistory(logs);
    } catch (err) {
      if (buildTokenRef.current !== token) return;
      setBuild({ status: 'error', steps: [], errors: [{ stage: 'error', text: err.message }], durationMs: null, details: null });
      setProblems([{ stage: 'error', text: err.message }]);
      setBottomOpen(true);
      setBottomTab('problems');
      showToast(err.message, 'error');
    } finally {
      if (buildTokenRef.current === token) setIsBuilding(false);
    }
  }, [db, saveAllDirty, showToast]);

  const openProject = useCallback(async (id, { build: autoBuild = true, silent = false } = {}) => {
    if (!id) return;
    try {
      const proj = await api.webProjectsGet(db, id);
      if (!proj) return;
      clearPreview();
      setConsoleLogs([]);
      applyProject(proj, true);
      setActiveProjectId(id);
      const logs = await api.webBuildLogs(db, id, 40).catch(() => []);
      setHistory(logs);
      if (autoBuild) await runBuild(id, { silent });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, applyProject, clearPreview, runBuild, showToast]);

  const loadProjects = useCallback(async ({ autoOpen = false } = {}) => {
    try {
      const list = await api.webProjectsList(db);
      setProjects(list);
      if (list.length > 0) {
        if (autoOpen) await openProject(list[0].id, { silent: true });
      } else {
        clearPreview();
        setActiveProjectId(null);
        setProject(null);
        setFiles({});
        setSaved({});
        setOpenPaths([]);
        setActivePath(null);
        setProblems([]);
        setBuild(idleBuild);
        setHistory([]);
      }
      return list;
    } catch (err) {
      showToast(err.message, 'error');
      return [];
    }
  }, [db, openProject, clearPreview, showToast]);

  useEffect(() => {
    if (db) loadProjects({ autoOpen: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const refreshProject = useCallback(async () => {
    if (!activeProjectIdRef.current) return;
    try {
      const proj = await api.webProjectsGet(db, activeProjectIdRef.current);
      if (proj) applyProject(proj, false);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, applyProject, showToast]);

  /* ------------------------------ files ---------------------------- */
  const dirtyPaths = useMemo(
    () => new Set(Object.keys(files).filter((p) => files[p] !== saved[p])),
    [files, saved]
  );

  const openFile = useCallback((path, line = null) => {
    if (!path) return;
    setOpenPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
    setReveal(line ? { path, line, column: 1, nonce: Date.now() } : null);
  }, []);

  const forceCloseFile = useCallback((path) => {
    setOpenPaths((prev) => {
      const idx = prev.indexOf(path);
      const next = prev.filter((p) => p !== path);
      if (path === activePath) {
        const fallback = next[Math.max(0, idx - 1)] || next[0] || null;
        setActivePath(fallback);
      }
      return next;
    });
  }, [activePath]);

  const closeFile = useCallback((path) => {
    if (path && filesRef.current[path] !== savedRef.current[path]) {
      setConfirmState({ kind: 'close-dirty-file', path });
      return;
    }
    forceCloseFile(path);
  }, [forceCloseFile]);

  const updateFile = useCallback((path, value) => {
    setFiles((prev) => ({ ...prev, [path]: value }));
  }, []);

  const saveFile = useCallback(async (path = activePath) => {
    if (!path || !activeProjectIdRef.current) return true;
    try {
      await api.webFileWrite(db, activeProjectIdRef.current, path, filesRef.current[path] ?? '', typeOf(path));
      setSaved((prev) => ({ ...prev, [path]: filesRef.current[path] ?? '' }));
      showToast(`Saved ${baseName(path)}`, 'ok');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  }, [activePath, db, showToast]);

  const saveAll = useCallback(async () => {
    if (!activeProjectIdRef.current) return true;
    try {
      await saveAllDirty(activeProjectIdRef.current);
      showToast('All changes saved', 'ok');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  }, [saveAllDirty, showToast]);

  /* Closing with unsaved edits asks first (VS Code-style guard). */
  const requestClose = useCallback(() => {
    const count = Object.keys(filesRef.current)
      .filter((p) => filesRef.current[p] !== savedRef.current[p]).length;
    if (count > 0) setDialog({ kind: 'close-studio', count });
    else onClose();
  }, [onClose]);

  const createFile = useCallback(async (path) => {
    if (!activeProjectIdRef.current) return;
    if (filesRef.current[path] !== undefined) throw new Error(`"${path}" already exists.`);
    await api.webFileWrite(db, activeProjectIdRef.current, path, '', typeOf(path));
    await refreshProject();
    openFile(path);
    showToast(`Created ${path}`, 'ok');
  }, [db, refreshProject, openFile, showToast]);

  const renameFile = useCallback(async (oldPath, newPath) => {
    if (!activeProjectIdRef.current) return;
    if (oldPath === newPath) return;
    if (filesRef.current[newPath] !== undefined) throw new Error(`"${newPath}" already exists.`);
    await api.webFileRename(db, activeProjectIdRef.current, oldPath, newPath);
    setOpenPaths((prev) => prev.map((p) => (p === oldPath ? newPath : p)));
    setActivePath((prev) => (prev === oldPath ? newPath : prev));
    await refreshProject();
    showToast(`Renamed to ${newPath}`, 'ok');
  }, [db, refreshProject, showToast]);

  const deleteFile = useCallback(async (path) => {
    if (!activeProjectIdRef.current) return;
    await api.webFileDelete(db, activeProjectIdRef.current, path);
    setOpenPaths((prev) => prev.filter((p) => p !== path));
    setActivePath((prev) => (prev === path ? null : prev));
    await refreshProject();
    showToast(`Deleted ${path}`, 'ok');
  }, [db, refreshProject, showToast]);

  /* ---------------------------- project ops ------------------------ */
  const createProject = useCallback(async (values) => {
    const created = await api.webProjectsCreate(db, {
      name: values.name,
      description: values.description,
      template: values.template,
      entryPoint: values.entryPoint,
      dataCollection: 'sample-data',
      allowWrites: false,
    });
    setProjects((prev) => [created, ...prev]);
    setDialog(null);
    await openProject(created.id, { build: true, silent: true });
    showToast(`Created "${created.name}"`, 'ok');
  }, [db, openProject, showToast]);

  const updateProjectMeta = useCallback(async (patch, { silent = false } = {}) => {
    if (!activeProjectIdRef.current) return;
    const updated = await api.webProjectsUpdate(db, activeProjectIdRef.current, patch);
    setProject((prev) => (prev ? { ...prev, ...updated } : prev));
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
    if (!silent) showToast('Project settings saved', 'ok');
  }, [db, showToast]);

  const duplicateProject = useCallback(async (proj, name) => {
    const dup = await api.webProjectsDuplicate(db, proj.id, name);
    setDialog(null);
    await loadProjects();
    await openProject(dup.id, { silent: true });
    showToast(`Duplicated as "${dup.name}"`, 'ok');
  }, [db, loadProjects, openProject, showToast]);

  const deleteProject = useCallback(async (proj) => {
    await api.webProjectsDelete(db, proj.id);
    setConfirmState(null);
    clearPreview();
    const list = await api.webProjectsList(db);
    setProjects(list);
    if (activeProjectIdRef.current === proj.id) {
      setActiveProjectId(null);
      setProject(null);
      setFiles({});
      setSaved({});
      setOpenPaths([]);
      setActivePath(null);
      setProblems([]);
      setBuild(idleBuild);
      setHistory([]);
      if (list[0]) await openProject(list[0].id, { silent: true });
    }
    showToast(`Deleted "${proj.name}"`, 'ok');
  }, [db, clearPreview, openProject, showToast]);

  const exportProject = useCallback(async (proj) => {
    try {
      const res = await api.webProjectExportFile(db, proj.id);
      if (!res.canceled) showToast(`Exported to ${res.path}`, 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, showToast]);

  const importProject = useCallback(async () => {
    try {
      const res = await api.webProjectImportFile(db);
      if (res.canceled) return;
      await loadProjects();
      await openProject(res.project.id, { silent: true });
      showToast(`Imported "${res.project.name}"`, 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, loadProjects, openProject, showToast]);

  /* ---------------------------- data bridge ------------------------ */
  useEffect(() => {
    const onMessage = async (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;

      if (data.source === 'pocketdb-preview') {
        setConsoleLogs((prev) => [...prev.slice(-499), { level: data.level || 'log', text: String(data.text ?? ''), ts: Date.now() }]);
        return;
      }
      if (data.source !== 'pocketdb-sdk') return;

      const reply = (payload) => {
        try { event.source.postMessage({ source: 'pocketdb-sdk-response', id: data.id, ...payload }, '*'); } catch { /* detached */ }
      };
      try {
        const collection = data.collection || projectRef.current?.dataCollection || 'sample-data';
        let result;
        if (data.method === 'find') {
          result = await api.find(db, collection, {
            filter: data.filter || {},
            skip: data.skip || 0,
            limit: Math.min(Number(data.limit) || 200, 1000),
          });
        } else if (data.method === 'count') {
          const found = await api.find(db, collection, { filter: data.filter || {}, skip: 0, limit: 1 });
          result = found.total;
        } else if (data.method === 'collections') {
          result = await api.listCollections(db);
        } else if (data.method === 'insert') {
          if (!projectRef.current?.allowWrites) throw new Error('Writes are disabled for this project. Enable them in the Database view.');
          result = await api.insertOne(db, collection, data.doc || {});
        } else {
          throw new Error(`Unknown PocketDB method "${data.method}".`);
        }
        reply({ ok: true, data: result });
      } catch (err) {
        reply({ ok: false, error: err.message });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [db]);

  /* --------------------------- collections ------------------------- */
  const loadCollections = useCallback(async () => {
    try {
      setCollections(await api.listCollections(db));
    } catch {
      setCollections([]);
    }
  }, [db]);

  useEffect(() => {
    if (view === 'database') loadCollections();
  }, [view, loadCollections]);

  /* ----------------------------- search ---------------------------- */
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results = [];
    for (const [path, content] of Object.entries(files)) {
      const matches = [];
      content.split('\n').forEach((line, i) => {
        if (line.toLowerCase().includes(q) && matches.length < 25) {
          matches.push({ line: i + 1, text: line.trim().slice(0, 160) || '(blank)' });
        }
      });
      if (matches.length) results.push({ path, matches });
    }
    return results.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 60);
  }, [files, searchQuery]);

  /* --------------------------- cursor reveal ----------------------- */
  useEffect(() => {
    if (!reveal || !editorRef.current || reveal.path !== activePath) return;
    const position = { lineNumber: reveal.line || 1, column: reveal.column || 1 };
    editorRef.current.revealPositionInCenter(position);
    editorRef.current.setPosition(position);
    editorRef.current.focus();
  }, [reveal, activePath]);

  /* ---------------------------- shortcuts -------------------------- */
  const actionRef = useRef({});
  actionRef.current = {
    saveFile,
    saveAll,
    runBuild,
    openFile,
    setBottomOpen,
    setSidebarOpen,
    setPreviewVisible,
    activePath,
  };

  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 's' && !e.shiftKey) {
        e.preventDefault();
        actionRef.current.saveFile();
      } else if (key === 'enter') {
        e.preventDefault();
        actionRef.current.runBuild();
      } else if (key === 'p' && e.shiftKey) {
        e.preventDefault();
        setPalette('commands');
      } else if (key === 'p') {
        e.preventDefault();
        setPalette('files');
      } else if (key === '`') {
        e.preventDefault();
        actionRef.current.setBottomOpen((v) => !v);
      } else if (key === 'b' && !e.shiftKey) {
        e.preventDefault();
        actionRef.current.setSidebarOpen((v) => !v);
      } else if (key === 'w' && !e.shiftKey) {
        if (actionRef.current.activePath) {
          e.preventDefault();
          closeFile(actionRef.current.activePath);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeFile]);

  /* ----------------------------- resize ---------------------------- */
  const startPreviewResize = (e) => {
    e.preventDefault();
    const row = rowRef.current;
    if (!row) return;
    const onMove = (ev) => {
      const rect = row.getBoundingClientRect();
      const pct = ((rect.right - ev.clientX) / rect.width) * 100;
      setPreviewPct(Math.min(75, Math.max(20, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startPanelResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = bottomHeight;
    const onMove = (ev) => {
      const next = startHeight + (startY - ev.clientY);
      setBottomHeight(Math.min(420, Math.max(90, next)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  /* --------------------------- palette data ------------------------ */
  const commandItems = useMemo(() => {
    const commands = [
      { id: 'new-project', label: 'Web Studio: New Project', icon: FolderPlus, run: () => setDialog({ kind: 'new-project' }) },
      { id: 'import-project', label: 'Web Studio: Import Project from JSON', icon: Upload, run: () => importProject() },
      { id: 'export-project', label: 'Web Studio: Export Project to JSON', icon: Download, run: () => project && exportProject(project) },
      { id: 'new-file', label: 'File: New File', icon: FilePlus, run: () => setDialog({ kind: 'new-file' }) },
      { id: 'save-file', label: 'File: Save', detail: 'Ctrl+S', icon: Save, run: () => saveFile() },
      { id: 'save-all', label: 'File: Save All', icon: Save, run: () => saveAll() },
      { id: 'run', label: 'Build: Run Project', detail: 'Ctrl+Enter', icon: Play, run: () => runBuild() },
      { id: 'reload-preview', label: 'Preview: Reload', icon: RotateCcw, run: () => runBuild(undefined, { silent: true }) },
      { id: 'toggle-sidebar', label: 'View: Toggle Sidebar', detail: 'Ctrl+B', icon: Files, run: () => setSidebarOpen((v) => !v) },
      { id: 'toggle-panel', label: 'View: Toggle Panel', detail: 'Ctrl+`', icon: Terminal, run: () => setBottomOpen((v) => !v) },
      { id: 'toggle-preview', label: 'View: Toggle Preview', icon: Globe, run: () => setPreviewVisible((v) => !v) },
      { id: 'show-problems', label: 'View: Show Problems', icon: AlertCircle, run: () => { setBottomOpen(true); setBottomTab('problems'); } },
      { id: 'show-output', label: 'View: Show Build Output', icon: Terminal, run: () => { setBottomOpen(true); setBottomTab('output'); } },
      { id: 'show-console', label: 'View: Show Preview Console', icon: Activity, run: () => { setBottomOpen(true); setBottomTab('console'); } },
      { id: 'view-explorer', label: 'View: Show Explorer', icon: Files, run: () => { setView('explorer'); setSidebarOpen(true); } },
      { id: 'view-search', label: 'View: Show Search', icon: Search, run: () => { setView('search'); setSidebarOpen(true); } },
      { id: 'view-projects', label: 'View: Show Projects', icon: FolderOpen, run: () => { setView('projects'); setSidebarOpen(true); } },
      { id: 'view-run', label: 'View: Show Run and Debug', icon: Play, run: () => { setView('run'); setSidebarOpen(true); } },
      { id: 'view-database', label: 'View: Show Database', icon: Database, run: () => { setView('database'); setSidebarOpen(true); } },
      { id: 'view-settings', label: 'View: Show Project Settings', icon: Settings, run: () => { setView('settings'); setSidebarOpen(true); } },
      { id: 'close-tab', label: 'File: Close Active Editor', detail: 'Ctrl+W', icon: X, run: () => activePath && closeFile(activePath) },
      { id: 'close-studio', label: 'Web Studio: Close Studio', detail: 'Alt+8 to reopen', icon: X, run: () => requestClose() },
    ];
    return commands.filter((c) => c.run);
  }, [activePath, project, saveFile, saveAll, runBuild, importProject, exportProject, closeFile, requestClose]);

  const fileItems = useMemo(
    () => Object.keys(files).sort((a, b) => a.localeCompare(b)).map((path) => {
      const { Icon, color } = fileVisual(path);
      return {
        id: `file:${path}`,
        label: path,
        detail: 'file',
        icon: Icon,
        run: () => openFile(path),
        color,
      };
    }),
    [files, openFile]
  );

  /* ----------------------------- render ---------------------------- */
  if (!db) return null;
  const activeFile = activePath ? { path: activePath } : null;

  const sidebarTitle = {
    explorer: 'Explorer', search: 'Search', projects: 'Projects',
    run: 'Run and Debug', database: 'Database', settings: 'Settings',
  }[view];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#1e1e1e] text-[#cccccc]">
      <div className="flex min-h-0 flex-1">
        <ActivityBar
          view={view}
          onChange={(id) => {
            if (id === view) setSidebarOpen((v) => !v);
            else { setView(id); setSidebarOpen(true); }
          }}
          onClose={requestClose}
        />

        {sidebarOpen && (
          <div className="flex w-[260px] shrink-0 flex-col border-r border-[#2a2a2a] bg-[#252526]">
            {view === 'explorer' && (
              <ExplorerPanel
                project={project}
                files={files}
                activePath={activePath}
                onOpen={openFile}
                onNewFile={() => setDialog({ kind: 'new-file' })}
                onRename={(path) => setDialog({ kind: 'rename-file', path })}
                onDelete={(path) => setConfirmState({ kind: 'delete-file', path })}
                onRefresh={refreshProject}
              />
            )}
            {view === 'search' && (
              <SearchPanel
                files={files}
                query={searchQuery}
                onQuery={setSearchQuery}
                results={searchResults}
                onOpen={openFile}
              />
            )}
            {view === 'projects' && (
              <ProjectsPanel
                projects={projects}
                activeProjectId={activeProjectId}
                offline
                onOpenProject={(id) => (id ? openProject(id) : loadProjects())}
                onNewProject={() => setDialog({ kind: 'new-project' })}
                onImport={importProject}
                onDuplicate={(p) => setDialog({ kind: 'duplicate-project', project: p })}
                onExport={exportProject}
                onDelete={(p) => setConfirmState({ kind: 'delete-project', project: p })}
              />
            )}
            {view === 'run' && (
              <RunPanel
                project={project}
                build={build}
                isBuilding={isBuilding}
                onRun={() => runBuild()}
                onShowOutput={() => { setBottomOpen(true); setBottomTab('output'); }}
                device={device}
                onDevice={setDevice}
                previewVisible={previewVisible}
                onTogglePreview={() => setPreviewVisible((v) => !v)}
                history={history}
              />
            )}
            {view === 'database' && (
              <DatabasePanel
                db={db}
                project={project}
                collections={collections}
                onPatch={(patch) => updateProjectMeta(patch).catch((err) => showToast(err.message, 'error'))}
                onRefresh={loadCollections}
                onRun={() => runBuild()}
              />
            )}
            {view === 'settings' && (
              <SettingsPanel
                project={project}
                version={version}
                onSave={(patch) => updateProjectMeta(patch).catch((err) => showToast(err.message, 'error'))}
                onDeleteProject={() => project && setConfirmState({ kind: 'delete-project', project })}
              />
            )}
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={rowRef} className="flex min-h-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <TabBar paths={openPaths} activePath={activePath} dirtyPaths={dirtyPaths} onOpen={openFile} onClose={closeFile} />
              <Breadcrumbs projectName={project?.name || 'project'} path={activePath} />
              <div className="relative min-h-0 flex-1">
                {isBuilding && <div className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-[#007acc]" />}
                {activeFile ? (
                  <MonacoEditor
                    height="100%"
                    width="100%"
                    path={activePath}
                    language={languageOf(activePath)}
                    value={files[activePath] ?? ''}
                    theme="vs-dark"
                    onChange={(value) => updateFile(activePath, value ?? '')}
                    onMount={(editor) => {
                      editorRef.current = editor;
                      editor.onDidChangeCursorPosition((ev) => {
                        setCursor({ line: ev.position.lineNumber, column: ev.position.column });
                      });
                    }}
                    options={{
                      minimap: { enabled: true, renderCharacters: false, maxColumn: 80 },
                      fontFamily: '"Cascadia Code", Consolas, "Courier New", monospace',
                      fontSize: 13,
                      lineHeight: 20,
                      wordWrap: 'off',
                      smoothScrolling: true,
                      cursorBlinking: 'smooth',
                      cursorSmoothCaretAnimation: 'on',
                      automaticLayout: true,
                      tabSize: 2,
                      insertSpaces: true,
                      detectIndentation: false,
                      renderLineHighlight: 'all',
                      bracketPairColorization: { enabled: true },
                      padding: { top: 8 },
                      scrollBeyondLastLine: false,
                      fixedOverflowWidgets: true,
                    }}
                  />
                ) : (
                  <WelcomeView
                    hasProject={Boolean(project)}
                    projectName={project?.name}
                    onNewProject={() => setDialog({ kind: 'new-project' })}
                    onRun={() => runBuild()}
                    onNewFile={() => setDialog({ kind: 'new-file' })}
                    onPalette={() => setPalette('commands')}
                    onOpenProjects={() => { setView('projects'); setSidebarOpen(true); }}
                  />
                )}
              </div>
            </div>

            {previewVisible && (
              <>
                <div
                  onMouseDown={startPreviewResize}
                  className="w-1 shrink-0 cursor-col-resize bg-[#2a2d2e] transition-colors hover:bg-[#007acc]"
                  title="Drag to resize preview"
                />
                <div className="flex min-h-0 flex-col" style={{ width: `${previewPct}%`, minWidth: 260 }}>
                  <PreviewPane
                    url={previewUrl}
                    build={build}
                    isBuilding={isBuilding}
                    device={device}
                    iframeRef={iframeRef}
                    onRun={() => runBuild()}
                    onReload={() => runBuild(undefined, { silent: true })}
                    onClose={() => setPreviewVisible(false)}
                  />
                </div>
              </>
            )}
          </div>

          {bottomOpen && (
            <BottomPanel
              tab={bottomTab}
              onTab={setBottomTab}
              problems={problems}
              build={build}
              consoleLogs={consoleLogs}
              onClearConsole={() => setConsoleLogs([])}
              onOpenProblem={(p) => {
                if (p.file && files[p.file] !== undefined) openFile(p.file, p.line || 1);
              }}
              onCollapse={() => setBottomOpen(false)}
              height={bottomHeight}
              onStartResize={startPanelResize}
            />
          )}
        </div>
      </div>

      <StatusBar
        db={db}
        project={project}
        problems={problems}
        build={build}
        isBuilding={isBuilding}
        cursor={cursor}
        previewVisible={previewVisible}
        onShowProblems={() => { setBottomOpen(true); setBottomTab('problems'); }}
        onShowOutput={() => { setBottomOpen(true); setBottomTab('output'); }}
        onRun={() => runBuild()}
      />

      {toast && (
        <div className={`fixed bottom-9 right-4 z-[60] max-w-sm rounded-md border px-3 py-2 text-xs shadow-2xl ${
          toast.kind === 'error'
            ? 'border-[#f48771]/50 bg-[#5a1d1d] text-[#f2b8b5]'
            : 'border-[#89d185]/40 bg-[#1f3a1f] text-[#b8e6b8]'
        }`}>
          <div className="flex items-start gap-2">
            {toast.kind === 'error' ? <AlertCircle size={14} className="mt-0.5 shrink-0" /> : <Check size={14} className="mt-0.5 shrink-0" />}
            <span className="break-words">{toast.text}</span>
            <button onClick={() => setToast(null)} className="ml-2 shrink-0 opacity-70 hover:opacity-100"><X size={12} /></button>
          </div>
        </div>
      )}

      {palette && (
        <StudioPalette mode={palette} items={palette === 'files' ? fileItems : commandItems} onClose={() => setPalette(null)} />
      )}

      {dialog?.kind === 'new-project' && (
        <ProjectFormDialog mode="create" onCancel={() => setDialog(null)} onSubmit={createProject} />
      )}

      {dialog?.kind === 'duplicate-project' && (
        <TextPromptDialog
          title="Duplicate project"
          subtitle={`Copies every file from "${dialog.project.name}"`}
          label="New project name"
          initialValue={`${dialog.project.name} (copy)`}
          submitLabel="Duplicate"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => duplicateProject(dialog.project, name)}
        />
      )}

      {dialog?.kind === 'new-file' && (
        <TextPromptDialog
          title="New file"
          subtitle="Path is relative to the project root"
          label="File path"
          initialValue="src/"
          placeholder="src/components/Button.jsx"
          submitLabel="Create file"
          validate={(value) => {
            if (!value) return 'Enter a file path.';
            if (value.startsWith('/') || value.includes('..')) return 'Use a relative path inside the project.';
            if (files[value] !== undefined) return 'That file already exists.';
            return null;
          }}
          onCancel={() => setDialog(null)}
          onSubmit={async (path) => {
            await createFile(path);
            setDialog(null);
          }}
        />
      )}

      {dialog?.kind === 'rename-file' && (
        <TextPromptDialog
          title="Rename file"
          subtitle={dialog.path}
          label="New path"
          initialValue={dialog.path}
          submitLabel="Rename"
          validate={(value) => {
            if (!value) return 'Enter a file path.';
            if (value.startsWith('/') || value.includes('..')) return 'Use a relative path inside the project.';
            return null;
          }}
          onCancel={() => setDialog(null)}
          onSubmit={async (path) => {
            await renameFile(dialog.path, path);
            setDialog(null);
          }}
        />
      )}

      {dialog?.kind === 'close-studio' && (
        <Modal
          title="Unsaved changes"
          subtitle={`${dialog.count} file${dialog.count === 1 ? '' : 's'} modified`}
          onClose={() => setDialog(null)}
          width="max-w-md"
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
              <Button variant="danger" onClick={onClose}>Discard and close</Button>
              <Button
                variant="primary"
                onClick={async () => {
                  const savedOk = await saveAll();
                  if (savedOk) onClose();
                  else setDialog(null);
                }}
              >
                <Save size={13} /> Save and close
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-300">
            Save your changes before closing Web Studio? Unsaved edits are lost otherwise.
          </p>
        </Modal>
      )}

      {confirmState?.kind === 'close-dirty-file' && (
        <Modal
          title="Unsaved changes"
          subtitle={confirmState.path}
          onClose={() => setConfirmState(null)}
          width="max-w-md"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmState(null)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const path = confirmState.path;
                  setConfirmState(null);
                  forceCloseFile(path);
                }}
              >
                Discard
              </Button>
              <Button
                variant="primary"
                onClick={async () => {
                  const path = confirmState.path;
                  const savedOk = await saveFile(path);
                  setConfirmState(null);
                  if (savedOk) forceCloseFile(path);
                }}
              >
                <Save size={13} /> Save and close
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-300">
            This file has unsaved edits. Save them before closing the tab?
          </p>
        </Modal>
      )}

      {confirmState?.kind === 'delete-file' && (
        <ConfirmDialog
          title="Delete file"
          message={`Delete "${confirmState.path}"? This cannot be undone.`}
          confirmLabel="Delete file"
          onCancel={() => setConfirmState(null)}
          onConfirm={() => deleteFile(confirmState.path).then(() => setConfirmState(null)).catch((err) => { setConfirmState(null); showToast(err.message, 'error'); })}
        />
      )}

      {confirmState?.kind === 'delete-project' && (
        <ConfirmDialog
          title="Delete project"
          message={`Delete project "${confirmState.project.name}" and all of its files and build logs?`}
          confirmLabel="Delete project"
          onCancel={() => setConfirmState(null)}
          onConfirm={() => deleteProject(confirmState.project).catch((err) => { setConfirmState(null); showToast(err.message, 'error'); })}
        />
      )}
    </div>
  );
}
