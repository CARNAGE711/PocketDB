/**
 * ExplorerRail — the calm 232px project rail.
 *
 * Project switcher, bound-database chip, hierarchical virtual file tree with
 * hover-only actions, and the four-step offline job stepper.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, Braces, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown,
  Circle, Code2, Database, FileCode2, FilePlus2, FileText, Folder, FolderOpen, FolderPlus,
  Loader2, Palette, RefreshCw, Trash2, Pencil, ListChecks,
} from 'lucide-react';
import {
  CountBadge, IconButton, MenuItem, Popover, Toggle, cx,
} from './primitives.jsx';
import { baseName, extOf, formatMs, jobState, makeTree } from './helpers.js';

/* ------------------------------------------------------------------ */
/* File visuals                                                       */
/* ------------------------------------------------------------------ */

function visualFor(path) {
  const ext = extOf(path);
  if (ext === 'jsx' || ext === 'tsx') return { Icon: FileCode2, tone: 'text-emerald-400/90' };
  if (['js', 'ts', 'mjs', 'cjs'].includes(ext)) return { Icon: FileCode2, tone: 'text-sky-300/80' };
  if (['css', 'scss', 'less'].includes(ext)) return { Icon: Palette, tone: 'text-violet-300/80' };
  if (ext === 'json') return { Icon: Braces, tone: 'text-amber-300/80' };
  if (['md', 'txt'].includes(ext)) return { Icon: FileText, tone: 'text-slate-400' };
  return { Icon: FileText, tone: 'text-slate-500' };
}

/* ------------------------------------------------------------------ */
/* File tree                                                          */
/* ------------------------------------------------------------------ */

function FileTree({ paths, activePath, dirtyPaths, onOpen, onRename, onDelete, collapseSignal }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  const tree = useMemo(() => makeTree(paths), [paths]);

  useEffect(() => {
    if (!collapseSignal) return;
    const all = [];
    const visit = (nodes) =>
      nodes.forEach((node) => {
        if (node.type === 'dir') {
          all.push(node.path);
          visit(node.children);
        }
      });
    visit(makeTree(paths));
    setCollapsed(new Set(all));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapseSignal]);

  const toggleDir = (path) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const rows = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        const open = !collapsed.has(node.path);
        rows.push(
          <button
            key={`dir:${node.path}`}
            type="button"
            onClick={() => toggleDir(node.path)}
            className="group flex w-full items-center gap-1 py-1.5 pr-2 text-left text-[12px] text-slate-300 transition-colors hover:bg-studio-hover"
            style={{ paddingLeft: 10 + depth * 12 }}
          >
            {open ? (
              <ChevronDown size={12} className="shrink-0 text-studio-faint" />
            ) : (
              <ChevronRight size={12} className="shrink-0 text-studio-faint" />
            )}
            {open ? (
              <FolderOpen size={13} className="shrink-0 text-amber-300/60" strokeWidth={1.8} />
            ) : (
              <Folder size={13} className="shrink-0 text-amber-300/60" strokeWidth={1.8} />
            )}
            <span className="truncate">{node.name}</span>
          </button>
        );
        if (open) walk(node.children, depth + 1);
        continue;
      }

      const { Icon, tone } = visualFor(node.path);
      const active = node.path === activePath;
      const dirty = dirtyPaths.has(node.path);

      rows.push(
        <div
          key={`file:${node.path}`}
          className={cx(
            'group relative flex items-center gap-1.5 py-1.5 pr-1.5 text-[12px] transition-colors',
            active
              ? 'bg-emerald-500/[0.08] text-slate-100'
              : 'text-slate-300 hover:bg-studio-hover'
          )}
          style={{ paddingLeft: 10 + depth * 12 + 16 }}
        >
          {active && <span className="absolute inset-y-1 left-0 w-0.5 rounded-r bg-emerald-400" />}
          <button
            type="button"
            onClick={() => onOpen(node.path)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title={node.path}
          >
            <Icon size={13} className={cx('shrink-0', tone)} strokeWidth={1.8} />
            <span className="truncate">{node.name}</span>
            {dirty && <span className="h-1 w-1 shrink-0 rounded-full bg-emerald-400" />}
          </button>
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={() => onRename(node.path)}
              title="Rename file"
              aria-label={`Rename ${baseName(node.path)}`}
              className="rounded p-0.5 text-studio-faint transition-colors hover:bg-white/10 hover:text-slate-200"
            >
              <Pencil size={11} />
            </button>
            <button
              type="button"
              onClick={() => onDelete(node.path)}
              title="Delete file"
              aria-label={`Delete ${baseName(node.path)}`}
              className="rounded p-0.5 text-studio-faint transition-colors hover:bg-rose-500/10 hover:text-rose-300"
            >
              <Trash2 size={11} />
            </button>
          </span>
        </div>
      );
    }
  };
  walk(tree, 0);

  if (!rows.length) {
    return (
      <div className="px-3 py-8 text-center">
        <FileText size={18} className="mx-auto mb-2 text-studio-faint/60" />
        <p className="text-[11px] text-studio-faint">No files yet.</p>
      </div>
    );
  }

  return <div className="pb-2">{rows}</div>;
}

/* ------------------------------------------------------------------ */
/* Offline job stepper                                                */
/* ------------------------------------------------------------------ */

function JobStepper({ build, isBuilding }) {
  const jobs = jobState(build, isBuilding);
  const done = jobs.filter((job) => job.status === 'done').length;
  const percent = Math.round((done / jobs.length) * 100);

  return (
    <div className="shrink-0 border-t border-studio-line px-3 py-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-studio-faint">
          <ListChecks size={11} /> Offline build
        </span>
        <span className="font-mono text-[10px] text-studio-faint">
          {build.durationMs != null ? formatMs(build.durationMs) : '—'}
        </span>
      </div>

      <div className="mb-2.5 h-[3px] overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className={cx(
            'h-full rounded-full transition-all duration-500',
            build.status === 'error' ? 'bg-rose-400/80' : 'bg-emerald-400/80'
          )}
          style={{ width: `${percent}%` }}
        />
      </div>

      <div className="space-y-1">
        {jobs.map((job) => (
          <div key={job.id} className="flex items-center gap-2 text-[11px]">
            <span
              className={cx(
                'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                job.status === 'done' && 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                job.status === 'active' && 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                job.status === 'error' && 'border-rose-500/30 bg-rose-500/10 text-rose-300',
                job.status === 'pending' && 'border-studio-line text-studio-faint'
              )}
            >
              {job.status === 'done' && <Check size={9} strokeWidth={3} />}
              {job.status === 'active' && <Loader2 size={9} className="animate-spin" />}
              {job.status === 'error' && <AlertCircle size={9} />}
              {job.status === 'pending' && <Circle size={6} />}
            </span>
            <span className={cx('min-w-0 flex-1 truncate', job.status === 'pending' ? 'text-studio-faint' : 'text-studio-muted')}>
              {job.label}
            </span>
            <span className="shrink-0 font-mono text-[9.5px] text-studio-faint">
              {job.ms != null ? formatMs(job.ms) : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Explorer rail                                                      */
/* ------------------------------------------------------------------ */

export default function ExplorerRail({
  project,
  projects,
  files,
  activePath,
  dirtyPaths,
  collections,
  build,
  isBuilding,
  onOpenFile,
  onNewFile,
  onNewFolder,
  onRenameFile,
  onDeleteFile,
  onRefreshFiles,
  onOpenProject,
  onNewProject,
  onManageProjects,
  onUpdateBinding,
  onRefreshCollections,
  onOpenData,
}) {
  const [collapseSignal, setCollapseSignal] = useState(0);
  const paths = Object.keys(files);
  const dirtyCount = dirtyPaths.size;
  const binding = project?.dataCollection || 'sample-data';
  const bindingMissing = project && !collections.some((collection) => collection.name === binding) && binding !== 'sample-data';

  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r border-studio-line bg-studio-elevated">
      {/* project selector + bound DB chip */}
      <div className="px-3 pb-2.5 pt-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[9.5px] font-medium uppercase tracking-[0.14em] text-studio-faint">Project</span>
          <button
            type="button"
            onClick={onManageProjects}
            className="rounded px-1 text-[10px] text-studio-faint transition-colors hover:bg-studio-hover hover:text-studio-text"
          >
            Manage
          </button>
        </div>

        <Popover
          width="w-[260px]"
          trigger={({ toggle }) => (
            <button
              type="button"
              onClick={toggle}
              className="flex w-full items-center gap-2 rounded-md border border-studio-line bg-white/[0.03] px-2.5 py-1.5 text-left transition-colors hover:border-studio-lineStrong"
            >
              <Code2 size={13} className="shrink-0 text-emerald-400/90" />
              <span className="min-w-0 flex-1 truncate text-[12px] text-slate-200">
                {project?.name || 'No project'}
              </span>
              <ChevronsUpDown size={12} className="shrink-0 text-studio-faint" />
            </button>
          )}
        >
          {(close) => (
            <div className="py-1">
              <p className="px-2.5 py-1 text-[9.5px] uppercase tracking-[0.14em] text-studio-faint">Projects</p>
              <div className="max-h-56 overflow-y-auto">
                {projects.length === 0 && (
                  <p className="px-2.5 py-2 text-[11px] text-studio-faint">No projects yet.</p>
                )}
                {projects.map((item) => (
                  <MenuItem
                    key={item.id}
                    icon={Code2}
                    label={item.name}
                    active={item.id === project?.id}
                    onClick={() => {
                      close();
                      onOpenProject(item.id);
                    }}
                  />
                ))}
              </div>
              <div className="my-1 border-t border-studio-line" />
              <MenuItem
                icon={FilePlus2}
                label="New project"
                onClick={() => {
                  close();
                  onNewProject();
                }}
              />
              <MenuItem
                icon={ListChecks}
                label="Manage projects"
                onClick={() => {
                  close();
                  onManageProjects();
                }}
              />
            </div>
          )}
        </Popover>

        <Popover
          width="w-[272px]"
          trigger={({ toggle }) => (
            <button
              type="button"
              onClick={() => {
                onRefreshCollections();
                toggle();
              }}
              className={cx(
                'mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] transition-colors',
                bindingMissing
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-studio-line bg-white/[0.02] text-studio-muted hover:border-studio-lineStrong hover:text-studio-text'
              )}
              title="Bound database collection"
            >
              <Database size={10} className="shrink-0 text-emerald-400/80" />
              <span className="truncate">DB: {binding}</span>
              <ChevronDown size={10} className="shrink-0 opacity-70" />
            </button>
          )}
        >
          {(close) => (
            <div className="p-3">
              <p className="text-[9.5px] font-medium uppercase tracking-[0.14em] text-studio-faint">Data binding</p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-studio-faint">
                The preview reads this collection through <span className="font-mono text-emerald-300/90">window.pocketdb</span>.
              </p>

              <label className="mt-3 block">
                <span className="mb-1 block text-[10px] uppercase tracking-wide text-studio-faint">Collection</span>
                <select
                  value={binding}
                  onChange={(event) => onUpdateBinding({ dataCollection: event.target.value })}
                  className="w-full rounded-md border border-studio-line bg-studio-canvas px-2 py-1.5 font-mono text-[11px] text-studio-text outline-none focus:border-emerald-500/50"
                >
                  <option value="sample-data">sample-data</option>
                  {collections.filter((collection) => collection.name !== 'sample-data').map((collection) => (
                    <option key={collection.name} value={collection.name}>{collection.name}</option>
                  ))}
                  {bindingMissing && <option value={binding}>{binding} (missing)</option>}
                </select>
              </label>

              <div className="mt-3 flex items-start justify-between gap-3 rounded-md border border-studio-line bg-white/[0.02] p-2">
                <div>
                  <p className="text-[11px] text-studio-text">Allow writes</p>
                  <p className="mt-0.5 text-[9.5px] leading-relaxed text-studio-faint">
                    Enables <span className="font-mono">pocketdb.insert()</span> from the preview.
                  </p>
                </div>
                <Toggle
                  on={Boolean(project?.allowWrites)}
                  onToggle={() => onUpdateBinding({ allowWrites: !project?.allowWrites })}
                  label="Allow preview writes"
                  disabled={!project}
                />
              </div>

              <div className="mt-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={onRefreshCollections}
                  className="inline-flex items-center gap-1 rounded px-1 py-1 text-[10px] text-studio-faint transition-colors hover:bg-studio-hover hover:text-studio-text"
                >
                  <RefreshCw size={10} /> Refresh
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onOpenData();
                  }}
                  className="inline-flex items-center gap-1 rounded px-1 py-1 text-[10px] text-emerald-300/90 transition-colors hover:bg-emerald-500/10"
                >
                  Open DB data <ChevronRight size={10} />
                </button>
              </div>
            </div>
          )}
        </Popover>
      </div>

      {/* explorer toolbar */}
      <div className="flex items-center justify-between border-t border-studio-line px-3 py-1.5">
        <span className="text-[9.5px] font-medium uppercase tracking-[0.14em] text-studio-faint">
          Explorer
        </span>
        <div className="flex items-center gap-0.5">
          <IconButton onClick={onNewFile} title="New file" aria-label="New file" className="h-6 w-6">
            <FilePlus2 size={12.5} />
          </IconButton>
          <IconButton onClick={onNewFolder} title="New folder" aria-label="New folder" className="h-6 w-6">
            <FolderPlus size={12.5} />
          </IconButton>
          <IconButton onClick={onRefreshFiles} title="Refresh files" aria-label="Refresh files" className="h-6 w-6">
            <RefreshCw size={12} />
          </IconButton>
          <IconButton
            onClick={() => setCollapseSignal((value) => value + 1)}
            title="Collapse folders"
            aria-label="Collapse folders"
            className="h-6 w-6"
          >
            <ChevronLeft size={12.5} className="rotate-90" />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <FileTree
          paths={paths}
          activePath={activePath}
          dirtyPaths={dirtyPaths}
          onOpen={onOpenFile}
          onRename={onRenameFile}
          onDelete={onDeleteFile}
          collapseSignal={collapseSignal}
        />
      </div>

      {dirtyCount > 0 && (
        <div className="flex items-center justify-between border-t border-studio-line px-3 py-1.5 text-[10px] text-studio-faint">
          <span>Unsaved changes</span>
          <CountBadge tone="accent">{dirtyCount}</CountBadge>
        </div>
      )}

      <JobStepper build={build} isBuilding={isBuilding} />
    </aside>
  );
}
