/**
 * StudioStatusBar — the 24px quiet footer.
 *
 * Left: local storage location and the engine's file format.
 * Right: offline engine state, the current bundle, app version and Ctrl+K.
 */
import { Command, Database, HardDrive } from 'lucide-react';
import { formatBytes } from './helpers.js';
import { Dot, Kbd, cx } from './primitives.jsx';

export default function StudioStatusBar({
  dataDir,
  db,
  build,
  isBuilding,
  version,
  onOpenPalette,
}) {
  const bundleBytes =
    build.status === 'ok' && build.details
      ? (Number(build.details.jsBytes) || 0) + (Number(build.details.cssBytes) || 0)
      : null;

  const bundleLabel = isBuilding
    ? 'Bundling…'
    : build.status === 'error'
      ? 'Build failed'
      : bundleBytes != null
        ? `Bundle ${formatBytes(bundleBytes)}`
        : 'No bundle';

  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-studio-line bg-studio-canvas px-3 text-[10px] text-studio-faint">
      <span
        className="flex min-w-0 items-center gap-1.5"
        title={dataDir || 'Local PocketDB storage'}
      >
        <HardDrive size={10} className="shrink-0 text-studio-faint" />
        <span className="max-w-[240px] truncate font-mono text-[9.5px] text-studio-muted">
          {dataDir || 'Local storage'}
        </span>
      </span>

      <span className="hidden items-center gap-1 sm:flex">
        <Database size={9.5} className="shrink-0" />
        <span className="truncate font-mono text-[9.5px]">{db || '—'}</span>
      </span>

      <span className="shrink-0 text-studio-faint/80">NDJSON</span>
      <span className="flex shrink-0 items-center gap-1">
        <Dot tone="muted" /> Offline
      </span>

      <span className="flex-1" />

      <button
        type="button"
        onClick={onOpenPalette}
        title="Open the command palette (Ctrl+K)"
        className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-studio-hover hover:text-studio-text"
      >
        <Dot tone="accent" />
        <span className="hidden sm:inline">Offline Engine Ready</span>
      </button>

      <span
        className={cx(
          'shrink-0 font-mono text-[9.5px]',
          isBuilding
            ? 'text-emerald-300'
            : build.status === 'error'
              ? 'text-rose-300'
              : bundleBytes != null
                ? 'text-studio-muted'
                : 'text-studio-faint/80'
        )}
      >
        {bundleLabel}
      </span>

      <span className="shrink-0 font-mono text-[9.5px]">v{version || '1.3.0'}</span>

      <button
        type="button"
        onClick={onOpenPalette}
        title="Command palette"
        className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-studio-hover hover:text-studio-text"
      >
        <Command size={9.5} />
        <Kbd className="border-0 bg-transparent px-0 text-[9px]">Ctrl+K</Kbd>
      </button>
    </footer>
  );
}
