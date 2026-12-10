/**
 * PreviewPane — slim viewport controls over a sandboxed, offline iframe.
 * No network access is possible from the frame; data flows through the
 * parent's postMessage bridge.
 */
import {
  AlertTriangle, Globe2, Loader2, Monitor, Play, RotateCcw, Smartphone, Tablet,
} from 'lucide-react';
import { formatMs, slugify } from './helpers.js';
import { IconButton, Toggle, cx } from './primitives.jsx';

const DEVICES = [
  { id: 'desktop', label: 'Desktop', icon: Monitor, title: 'Desktop viewport', width: '100%' },
  { id: 'tablet', label: 'Tablet', icon: Tablet, title: 'Tablet viewport', width: 640 },
  { id: 'mobile', label: 'Mobile', icon: Smartphone, title: 'Mobile viewport', width: 390 },
];

function PreviewEmpty({ build, isBuilding, onRun, onOpenProblems }) {
  if (isBuilding) {
    return (
      <div className="flex flex-col items-center justify-center text-center">
        <Loader2 size={18} className="mb-3 animate-spin text-emerald-400" />
        <p className="text-[12px] text-studio-text">Compiling offline bundle…</p>
        <p className="mt-1 text-[10.5px] text-studio-faint">esbuild is resolving your virtual files.</p>
      </div>
    );
  }

  if (build.status === 'error') {
    return (
      <div className="flex max-w-xs flex-col items-center justify-center text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-rose-500/25 bg-rose-500/10">
          <AlertTriangle size={17} className="text-rose-300" />
        </div>
        <p className="text-[12px] text-studio-text">Build failed</p>
        <p className="mt-1 text-[10.5px] leading-relaxed text-studio-faint">
          Fix the reported problems, then run again.
        </p>
        <button
          type="button"
          onClick={onOpenProblems}
          className="mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 transition-colors hover:bg-rose-500/20"
        >
          Open problems
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/[0.08]">
        <Play size={17} className="text-emerald-300" fill="currentColor" />
      </div>
      <p className="text-[12px] text-studio-text">Preview is idle</p>
      <p className="mt-1 max-w-[220px] text-[10.5px] leading-relaxed text-studio-faint">
        Run the project to build and mount it in the sandbox.
      </p>
      <button
        type="button"
        onClick={onRun}
        className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-medium text-[#04120c] transition-colors hover:bg-emerald-400"
      >
        <Play size={10} fill="currentColor" /> Run project
      </button>
    </div>
  );
}

export default function PreviewPane({
  project,
  previewUrl,
  build,
  isBuilding,
  device,
  onDevice,
  autoRun,
  onToggleAutoRun,
  onReload,
  onRun,
  iframeRef,
  onOpenProblems,
}) {
  const width = DEVICES.find((item) => item.id === device)?.width || '100%';
  const path = `preview://${slugify(project?.name || 'app')}/`;

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-studio-pane">
      <div className="relative flex h-10 shrink-0 items-center gap-2 border-b border-studio-line px-3">
        {isBuilding && <span className="absolute inset-x-0 top-0 h-px animate-pulse bg-emerald-400/80" />}
        <Globe2 size={12} className="shrink-0 text-emerald-400/70" />
        <span className="shrink-0 text-[10.5px] font-medium uppercase tracking-[0.1em] text-studio-faint">Preview</span>
        <span
          className="hidden min-w-0 items-center gap-1.5 rounded border border-studio-line bg-white/[0.02] px-1.5 py-0.5 font-mono text-[9.5px] text-studio-faint sm:flex"
          title={path}
        >
          <span className="h-1 w-1 shrink-0 rounded-full bg-emerald-400/80" />
          <span className="truncate">{path}</span>
        </span>

        <div className="flex-1" />

        {build.status === 'ok' && (
          <span className="hidden font-mono text-[9.5px] text-studio-faint lg:inline">{formatMs(build.durationMs)}</span>
        )}

        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-studio-faint" title="Rebuild automatically after Ctrl+S">
          <span className="hidden xl:inline">Auto-run</span>
          <Toggle on={autoRun} onToggle={onToggleAutoRun} label="Auto-run after save" />
        </label>

        <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-studio-line bg-white/[0.02] p-0.5">
          {DEVICES.map(({ id, label, icon: Icon, title }) => (
            <button
              key={id}
              type="button"
              onClick={() => onDevice(id)}
              title={title}
              aria-label={title}
              aria-pressed={device === id}
              className={cx(
                'flex h-5 items-center justify-center gap-1 rounded-[4px] px-1.5 transition-colors',
                device === id
                  ? 'bg-studio-accentSoft text-emerald-200'
                  : 'text-studio-faint hover:bg-studio-hover hover:text-studio-text'
              )}
            >
              <Icon size={11} strokeWidth={1.9} />
              <span className="hidden text-[9.5px] xl:inline">{label}</span>
            </button>
          ))}
        </div>

        <IconButton
          onClick={onReload}
          disabled={!project || isBuilding}
          title="Rebuild preview"
          aria-label="Rebuild preview"
          className="h-6 w-6"
        >
          <RotateCcw size={12} className={isBuilding ? 'animate-spin' : ''} />
        </IconButton>
      </div>

      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-studio-canvas p-3">
        {previewUrl ? (
          <div
            className="h-full overflow-hidden rounded-md border border-studio-line bg-white"
            style={{ width, maxWidth: '100%' }}
          >
            <iframe
              ref={iframeRef}
              src={previewUrl}
              title="Web Studio preview"
              className="h-full w-full border-0 bg-white"
              sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
            />
          </div>
        ) : (
          <PreviewEmpty
            build={build}
            isBuilding={isBuilding}
            onRun={onRun}
            onOpenProblems={onOpenProblems}
          />
        )}
      </div>
    </section>
  );
}
