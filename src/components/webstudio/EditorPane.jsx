/**
 * EditorPane — low-profile tabs and a Monaco surface that blends into the
 * #0c1119 workspace. The minimap stays off by default and is one click away.
 */
import { FileCode2, FileText, Map as MapIcon, Search, X, Save } from 'lucide-react';
import MonacoEditor from '@monaco-editor/react';
import '../../lib/monacoSetup.js';
import { baseName, languageOf } from './helpers.js';
import { IconButton, Kbd, cx } from './primitives.jsx';

function BinaryAssetPanel({ path }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-studio-line bg-white/[0.03]">
        <FileText size={20} className="text-studio-faint" />
      </div>
      <p className="text-[13px] text-studio-text">Binary asset</p>
      <p className="mt-1 max-w-sm break-all font-mono text-[11px] text-studio-muted">{path}</p>
      <p className="mt-2 max-w-sm text-[11px] leading-relaxed text-studio-faint">
        The file is part of the imported folder and is served from disk when the preview builds.
        Edit it with an external editor, then press Rebuild.
      </p>
    </div>
  );
}

function EditorTabs({ openPaths, activePath, dirtyPaths, onOpenFile, onCloseFile }) {
  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-studio-line bg-studio-pane">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {openPaths.map((path) => {
          const active = path === activePath;
          const dirty = dirtyPaths.has(path);
          return (
            <div
              key={path}
              className={cx(
                'group relative flex shrink-0 items-center gap-1.5 border-r border-studio-line pl-3 pr-1.5 text-[11.5px] transition-colors',
                active
                  ? 'bg-white/[0.04] text-slate-100'
                  : 'text-studio-muted hover:bg-studio-hover hover:text-studio-text'
              )}
            >
              {active && <span className="absolute inset-x-0 top-0 h-px bg-emerald-400/80" />}
              <button
                type="button"
                onClick={() => onOpenFile(path)}
                className="flex items-center gap-1.5"
                title={path}
              >
                <FileCode2 size={12} className={active ? 'text-emerald-400/90' : 'text-studio-faint'} />
                <span className="max-w-[150px] truncate">{baseName(path)}</span>
              </button>
              <button
                type="button"
                onClick={() => onCloseFile(path)}
                aria-label={`Close ${baseName(path)}`}
                title={dirty ? 'Unsaved changes — close tab' : `Close ${baseName(path)}`}
                className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-studio-faint transition-colors hover:bg-white/10 hover:text-slate-200"
              >
                {dirty ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 group-hover:hidden" />
                ) : null}
                <X size={11} className={dirty ? 'hidden group-hover:block' : ''} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function EditorPane({
  openPaths,
  activePath,
  files,
  binaryPaths = new Set(),
  dirtyPaths,
  minimap,
  onToggleMinimap,
  onOpenFile,
  onCloseFile,
  onChange,
  onMount,
  onNewFile,
  onQuickOpen,
}) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-studio-pane">
      <div className="flex items-stretch">
        <div className="min-w-0 flex-1">
          <EditorTabs
            openPaths={openPaths}
            activePath={activePath}
            dirtyPaths={dirtyPaths}
            onOpenFile={onOpenFile}
            onCloseFile={onCloseFile}
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5 border-b border-studio-line bg-studio-pane px-1.5">
          <IconButton
            onClick={onToggleMinimap}
            active={minimap}
            title={`${minimap ? 'Hide' : 'Show'} minimap`}
            aria-label={`${minimap ? 'Hide' : 'Show'} minimap`}
            className="h-6 w-6"
          >
            <MapIcon size={12.5} />
          </IconButton>
          <IconButton onClick={onQuickOpen} title="Quick open (Ctrl+P)" aria-label="Quick open file" className="h-6 w-6">
            <Search size={12.5} />
          </IconButton>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {activePath && binaryPaths.has(activePath) ? (
          <BinaryAssetPanel path={activePath} />
        ) : activePath ? (
          <MonacoEditor
            height="100%"
            width="100%"
            path={activePath}
            language={languageOf(activePath)}
            value={files[activePath] ?? ''}
            theme="pocketdb-dark"
            keepCurrentModel
            onChange={(value) => onChange(activePath, value ?? '')}
            onMount={onMount}
            options={{
              minimap: { enabled: minimap, renderCharacters: false, maxColumn: 80 },
              fontFamily: '"JetBrains Mono", "Fira Code", Consolas, monospace',
              fontLigatures: true,
              fontSize: 13,
              lineHeight: 22,
              padding: { top: 12, bottom: 16 },
              wordWrap: 'off',
              smoothScrolling: true,
              cursorBlinking: 'smooth',
              cursorSmoothCaretAnimation: 'on',
              automaticLayout: true,
              tabSize: 2,
              insertSpaces: true,
              detectIndentation: false,
              renderLineHighlight: 'line',
              renderLineHighlightOnlyWhenFocus: false,
              bracketPairColorization: { enabled: true },
              guides: { indentation: true, bracketPairs: false },
              scrollBeyondLastLine: false,
              overviewRulerBorder: false,
              hideCursorInOverviewRuler: true,
              scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
              fixedOverflowWidgets: true,
              stickyScroll: { enabled: false },
            }}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center px-8 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-studio-line bg-white/[0.03]">
              <FileCode2 size={20} className="text-studio-faint" />
            </div>
            <p className="text-[13px] text-studio-text">No file open</p>
            <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-studio-faint">
              Choose a file in the Explorer, or jump straight to one with quick open.
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={onNewFile}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-studio-line bg-white/[0.03] px-2.5 text-[11px] text-studio-text transition-colors hover:border-studio-lineStrong hover:bg-studio-hover"
              >
                <Save size={11} /> New file
              </button>
              <button
                type="button"
                onClick={onQuickOpen}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] text-studio-muted transition-colors hover:bg-studio-hover hover:text-studio-text"
              >
                Quick open <Kbd>Ctrl+P</Kbd>
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
