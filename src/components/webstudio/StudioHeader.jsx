/**
 * StudioHeader — one airy 48px row: identity + breadcrumb + live build status
 * on the left, and only the highest-value controls on the right. Secondary
 * tools live in the overflow menu so the bar stays calm.
 */
import {
  ArrowLeft, Boxes, ChevronRight, Code2, Columns2, Command, Download, Eye,
  FolderOpen, LayoutTemplate, Loader2, MoreHorizontal, PanelLeftClose, PanelLeftOpen,
  Play, Search, Settings, Terminal, Upload,
} from 'lucide-react';
import { formatMs } from './helpers.js';
import {
  Dot, IconButton, Kbd, MenuItem, Popover, Segmented, StudioButton,
} from './primitives.jsx';
import { TEMPLATES } from './helpers.js';

const VIEW_OPTIONS = [
  { id: 'split', label: 'Split', icon: Columns2, title: 'Editor and preview' },
  { id: 'code', label: 'Code', icon: Code2, title: 'Editor only' },
  { id: 'preview', label: 'Preview', icon: Eye, title: 'Preview only' },
];

export default function StudioHeader({
  project,
  build,
  isBuilding,
  viewMode,
  onViewMode,
  explorerOpen,
  onToggleExplorer,
  onRun,
  onTemplates,
  onOpenPalette,
  onOpenFiles,
  onOpenProjects,
  onOpenSettings,
  onOpenTerminal,
  onImport,
  onImportFolder,
  onExport,
  onOpenJobLog,
  onClose,
}) {
  const status = isBuilding
    ? { label: 'Building', dot: 'accent', pulse: true }
    : build.status === 'ok'
      ? { label: 'Ready', dot: 'accent', pulse: false }
      : build.status === 'error'
        ? { label: 'Build error', dot: 'danger', pulse: false }
        : { label: 'Idle', dot: 'muted', pulse: false };

  const duration = build.status === 'ok' || build.status === 'error' ? formatMs(build.durationMs) : null;

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-studio-line bg-studio-elevated px-2.5">
      <IconButton onClick={onClose} aria-label="Close Web Studio" title="Back to PocketDB (Alt+8)">
        <ArrowLeft size={16} />
      </IconButton>

      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/25 bg-emerald-500/10">
        <Boxes size={13} className="text-emerald-400" />
      </div>

      <IconButton
        onClick={onToggleExplorer}
        aria-label={explorerOpen ? 'Hide explorer' : 'Show explorer'}
        title={`${explorerOpen ? 'Hide' : 'Show'} explorer (Ctrl+B)`}
        className="hidden sm:inline-flex"
      >
        {explorerOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
      </IconButton>

      <nav className="flex min-w-0 items-center gap-1 text-[12px]" aria-label="Breadcrumb">
        <button
          type="button"
          onClick={onOpenProjects}
          className="hidden shrink-0 rounded px-1 py-0.5 text-studio-muted transition-colors hover:bg-studio-hover hover:text-studio-text sm:block"
        >
          Projects
        </button>
        <ChevronRight size={12} className="hidden shrink-0 text-studio-faint sm:block" />
        <span className="min-w-0 truncate px-1 font-medium text-slate-200">
          {project?.name || 'No project'}
        </span>
      </nav>

      <button
        type="button"
        onClick={onOpenJobLog}
        title="Open the offline job log"
        className="ml-1 hidden h-6 shrink-0 items-center gap-1.5 rounded-full border border-studio-line bg-white/[0.03] px-2.5 text-[11px] text-studio-muted transition-colors hover:border-studio-lineStrong hover:text-studio-text md:flex"
      >
        <Dot tone={status.dot} pulse={status.pulse} />
        <span className={status.dot === 'danger' ? 'text-rose-300' : 'text-studio-text'}>{status.label}</span>
        {duration && <span className="font-mono text-[10px] text-studio-faint">· {duration}</span>}
        <span className="text-studio-faint">· Offline</span>
      </button>

      <div className="flex-1" />

      <Segmented options={VIEW_OPTIONS} value={viewMode} onChange={onViewMode} className="hidden sm:flex" />

      <Popover
        width="w-60"
        align="right"
        trigger={({ toggle }) => (
          <StudioButton variant="ghost" onClick={toggle} title="Start from a template">
            <LayoutTemplate size={13} />
            <span className="hidden xl:inline">Templates</span>
          </StudioButton>
        )}
      >
        {(close) => (
          <div className="py-1">
            <p className="px-2.5 pb-1 pt-1 text-[10px] uppercase tracking-[0.12em] text-studio-faint">Starter templates</p>
            {TEMPLATES.map((template) => (
              <MenuItem
                key={template.id}
                icon={LayoutTemplate}
                label={template.label}
                hint={template.hint}
                onClick={() => {
                  close();
                  onTemplates(template.id);
                }}
              />
            ))}
            <div className="my-1 border-t border-studio-line" />
            <MenuItem
              icon={FolderOpen}
              label="Manage projects"
              onClick={() => {
                close();
                onOpenProjects();
              }}
            />
          </div>
        )}
      </Popover>

      <StudioButton
        variant="primary"
        onClick={onRun}
        disabled={!project || isBuilding}
        title="Build and run (Ctrl+Enter)"
        className="h-8 px-3"
      >
        {isBuilding ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} fill="currentColor" />}
        <span>{isBuilding ? 'Building' : 'Run'}</span>
        <Kbd className="ml-0.5 hidden border-black/10 bg-black/10 text-black/50 xl:inline-flex">Ctrl+↵</Kbd>
      </StudioButton>

      <StudioButton variant="subtle" onClick={onOpenTerminal} title="Integrated terminal" aria-label="Open integrated terminal" className="h-8 px-2">
        <Terminal size={13} />
      </StudioButton>

      <StudioButton variant="subtle" onClick={onOpenPalette} title="Command palette (Ctrl+K)" className="h-8 px-2">
        <Command size={12} />
        <span className="font-mono text-[10px] text-studio-muted">⌘K</span>
      </StudioButton>

      <Popover
        width="w-56"
        align="right"
        trigger={({ toggle }) => (
          <IconButton onClick={toggle} aria-label="More tools" title="More tools">
            <MoreHorizontal size={16} />
          </IconButton>
        )}
      >
        {(close) => (
          <div className="py-1">
            <MenuItem
              icon={Search}
              label="Quick open file"
              detail="Ctrl+P"
              onClick={() => {
                close();
                onOpenFiles();
              }}
            />
            {project && (
              <MenuItem
                icon={Settings}
                label="Project settings"
                onClick={() => {
                  close();
                  onOpenSettings();
                }}
              />
            )}
            <div className="my-1 border-t border-studio-line" />
            <MenuItem
              icon={Terminal}
              label="Integrated terminal"
              onClick={() => {
                close();
                onOpenTerminal();
              }}
            />
            <MenuItem
              icon={FolderOpen}
              label="Projects"
              onClick={() => {
                close();
                onOpenProjects();
              }}
            />
            <MenuItem
              icon={FolderOpen}
              label="Open React folder"
              onClick={() => {
                close();
                onImportFolder();
              }}
            />
            <MenuItem
              icon={Upload}
              label="Import project JSON"
              onClick={() => {
                close();
                onImport();
              }}
            />
            <MenuItem
              icon={Download}
              label="Export project"
              onClick={() => {
                close();
                onExport();
              }}
            />
          </div>
        )}
      </Popover>
    </header>
  );
}
