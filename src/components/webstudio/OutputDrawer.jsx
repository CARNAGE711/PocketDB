/**
 * OutputDrawer — the compact bottom console for the preview column.
 * Tabs: Console · Problems · Job Log · DB Data · Terminal. The drawer is
 * resizable and defaults to a small height so the preview keeps focus.
 */
import { useState } from 'react';
import {
  AlertCircle, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Copy, Database,
  ListChecks, Loader2, RefreshCw, SquareTerminal, Terminal, Trash2,
} from 'lucide-react';
import { baseName, clockOf, copyText, formatMs } from './helpers.js';
import { CountBadge, Dot, IconButton, cx } from './primitives.jsx';
import TerminalView from './TerminalView.jsx';

const TABS = [
  { id: 'console', label: 'Console', icon: SquareTerminal },
  { id: 'problems', label: 'Problems', icon: AlertCircle },
  { id: 'log', label: 'Job Log', icon: ListChecks },
  { id: 'data', label: 'DB Data', icon: Database },
  { id: 'terminal', label: 'Terminal', icon: Terminal },
];

const LEVEL_STYLES = {
  error: { symbol: '✕', tone: 'text-rose-300' },
  warn: { symbol: '⚠', tone: 'text-amber-300' },
  info: { symbol: '›', tone: 'text-sky-300' },
  debug: { symbol: '·', tone: 'text-studio-faint' },
  log: { symbol: '›', tone: 'text-studio-muted' },
};

function CopyAction({ text, title = 'Copy' }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={copied ? 'Copied' : title}
      aria-label={title}
      onClick={async (event) => {
        event.stopPropagation();
        if (await copyText(text)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }
      }}
      className="rounded p-0.5 text-studio-faint opacity-0 transition-opacity hover:bg-white/10 hover:text-slate-200 group-hover:opacity-100"
    >
      {copied ? <CheckCircle2 size={11} className="text-emerald-400" /> : <Copy size={11} />}
    </button>
  );
}

function EmptyRow({ children }) {
  return <p className="px-3 py-4 text-[10.5px] text-studio-faint">{children}</p>;
}

function ConsoleRows({ logs }) {
  if (!logs.length) {
    return <EmptyRow>Console is empty. console.log() output and runtime errors from the preview appear here.</EmptyRow>;
  }
  return (
    <div className="py-1">
      {logs.map((entry, index) => {
        const style = LEVEL_STYLES[entry.level] || LEVEL_STYLES.log;
        return (
          <div key={`${entry.ts}-${index}`} className="group flex items-start gap-2 px-3 py-[3px] hover:bg-white/[0.03]">
            <span className="w-[54px] shrink-0 font-mono text-[9px] leading-[17px] text-studio-faint/70">{clockOf(entry.ts)}</span>
            <span className={cx('w-2 shrink-0 text-center text-[10px] leading-[17px]', style.tone)}>{style.symbol}</span>
            <span className={cx('min-w-0 flex-1 whitespace-pre-wrap break-all text-[10.5px] leading-[17px]', style.tone)}>
              {entry.text}
            </span>
            <CopyAction text={entry.text} title="Copy message" />
          </div>
        );
      })}
    </div>
  );
}

function ProblemRows({ problems, onOpenProblem }) {
  if (!problems.length) {
    return (
      <div className="flex items-center gap-1.5 px-3 py-4 text-[10.5px] text-emerald-300/80">
        <CheckCircle2 size={12} /> No problems detected.
      </div>
    );
  }
  return (
    <div className="py-1">
      {problems.map((problem, index) => {
        const location = problem.file
          ? `${baseName(problem.file)}${problem.line ? `:${problem.line}` : ''}`
          : problem.stage || 'build';
        const text = String(problem.text || 'Build error');
        return (
          <div
            key={`${problem.file || problem.stage || 'error'}-${problem.line || 0}-${index}`}
            className="group flex items-start gap-2 px-3 py-[3px] hover:bg-white/[0.03]"
          >
            <button
              type="button"
              onClick={() => onOpenProblem(problem)}
              className="flex min-w-0 flex-1 items-start gap-2 text-left"
            >
              <AlertCircle size={11} className="mt-0.5 shrink-0 text-rose-300" />
              <span className="min-w-0 flex-1 break-words text-[10.5px] leading-[17px] text-slate-300">{text}</span>
            </button>
            <span className="shrink-0 font-mono text-[9px] leading-[17px] text-studio-faint">{location}</span>
            <CopyAction text={`${location}: ${text}`} title="Copy problem" />
          </div>
        );
      })}
    </div>
  );
}

function LogRows({ history }) {
  if (!history.length) {
    return <EmptyRow>No builds yet. Run the project to record an offline job log.</EmptyRow>;
  }
  return (
    <div className="py-1">
      {history.map((entry) => (
        <div key={entry._id} className="group flex items-start gap-2 px-3 py-[3px] hover:bg-white/[0.03]">
          <span className="w-[54px] shrink-0 font-mono text-[9px] leading-[17px] text-studio-faint/70">{clockOf(entry.createdAt)}</span>
          <span className={cx('shrink-0 text-[10px] leading-[17px]', entry.status === 'ok' ? 'text-emerald-400/90' : 'text-rose-300')}>
            {entry.status === 'ok' ? '✓' : '✕'}
          </span>
          <span className="w-[62px] shrink-0 font-mono text-[9.5px] leading-[17px] text-sky-300/80">{entry.stage}</span>
          <span className="min-w-0 flex-1 break-words text-[10.5px] leading-[17px] text-studio-muted">{entry.output}</span>
          <span className="shrink-0 font-mono text-[9px] leading-[17px] text-studio-faint">{formatMs(entry.durationMs)}</span>
          <CopyAction text={`${clockOf(entry.createdAt)} ${entry.stage} ${entry.output}`} title="Copy log row" />
        </div>
      ))}
    </div>
  );
}

function DataRows({ project, rows, total, loading, error, onRefresh }) {
  return (
    <div>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-studio-line bg-studio-pane/95 px-3 py-1.5 backdrop-blur">
        <span className="font-mono text-[10px] text-emerald-300/90">{project?.dataCollection || 'sample-data'}</span>
        <span className="text-[9.5px] text-studio-faint">{total} record{total === 1 ? '' : 's'}</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[9.5px] text-studio-faint transition-colors hover:bg-studio-hover hover:text-studio-text"
        >
          <RefreshCw size={9.5} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>
      {error && <p className="px-3 py-4 text-[10.5px] text-rose-300">{error}</p>}
      {!error && loading && (
        <div className="flex items-center gap-2 px-3 py-4 text-[10.5px] text-studio-faint">
          <Loader2 size={11} className="animate-spin" /> Reading records…
        </div>
      )}
      {!error && !loading && rows.length === 0 && (
        <p className="px-3 py-4 text-[10.5px] text-studio-faint">
          This collection is empty. The preview can read it, but there is nothing to show yet.
        </p>
      )}
      {!error && !loading && rows.map((row, index) => (
        <details key={row._id || index} className="group border-b border-white/[0.04]">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-[10.5px] text-studio-muted marker:content-none hover:bg-white/[0.03]">
            <ChevronRight size={10} className="shrink-0 text-studio-faint transition-transform group-open:rotate-90" />
            <span className="truncate font-mono text-[10px] text-slate-300">{row._id || `row ${index + 1}`}</span>
            <span className="ml-auto shrink-0 text-[9px] text-studio-faint">{Object.keys(row).length} fields</span>
            <CopyAction text={JSON.stringify(row, null, 2)} title="Copy record JSON" />
          </summary>
          <pre className="overflow-x-auto px-7 pb-2 text-[9.5px] leading-relaxed text-studio-faint">{JSON.stringify(row, null, 2)}</pre>
        </details>
      ))}
    </div>
  );
}

export default function OutputDrawer({
  open,
  tab,
  onTab,
  onToggle,
  consoleLogs,
  problems,
  history,
  project,
  dbRows,
  dbTotal,
  dbLoading,
  dbError,
  terminal,
  height = 168,
  onStartResize,
  onClearConsole,
  onRefreshDb,
  onOpenProblem,
}) {
  const counts = {
    console: consoleLogs.length,
    problems: problems.length,
    log: history.length,
    data: dbTotal,
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={onToggle}
        className="flex h-8 w-full shrink-0 items-center gap-2 border-t border-studio-line bg-studio-elevated px-3 text-[10px] text-studio-faint transition-colors hover:bg-studio-hover hover:text-studio-text"
        title="Show output (Ctrl+`)"
      >
        <SquareTerminal size={11} />
        <span className="uppercase tracking-[0.1em]">Output</span>
        {counts.problems > 0 && <CountBadge tone="danger">{counts.problems}</CountBadge>}
        {terminal?.running && <Dot tone="accent" pulse />}
        <span className="ml-auto flex items-center gap-1">
          Show <ChevronUp size={11} />
        </span>
      </button>
    );
  }

  const activeLabel = TABS.find((item) => item.id === tab)?.label || 'Output';
  const copyAllText = () => {
    if (tab === 'console') return consoleLogs.map((entry) => `[${clockOf(entry.ts)}] ${entry.text}`).join('\n');
    if (tab === 'problems') {
      return problems.map((problem) => `${problem.file || problem.stage || 'build'}${problem.line ? `:${problem.line}` : ''} — ${problem.text}`).join('\n');
    }
    if (tab === 'log') {
      return history.map((entry) => `[${clockOf(entry.createdAt)}] ${entry.stage} ${entry.status} ${entry.output}`).join('\n');
    }
    if (tab === 'terminal' && terminal) {
      return terminal.blocks
        .map((block) => [block.command ? `❯ ${block.command}` : '', ...block.chunks.map((chunk) => chunk.text)].join(''))
        .join('\n');
    }
    return dbRows.map((row) => JSON.stringify(row, null, 2)).join('\n\n');
  };

  return (
    <section
      className="relative flex shrink-0 flex-col border-t border-studio-line bg-studio-pane"
      style={{ height }}
      data-drawer
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize output"
        title="Drag to resize output"
        onMouseDown={onStartResize}
        className="absolute inset-x-0 -top-[3px] z-20 h-[5px] cursor-row-resize"
      />
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-studio-line px-2">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          const count = counts[id];
          return (
            <button
              key={id}
              type="button"
              onClick={() => onTab(id)}
              data-drawer-tab={id}
              className={cx(
                'relative flex h-full items-center gap-1.5 px-1.5 text-[10px] transition-colors',
                active ? 'text-slate-100' : 'text-studio-faint hover:text-studio-muted'
              )}
            >
              <Icon size={10.5} className={active ? 'text-emerald-400/90' : ''} />
              <span>{label}</span>
              {count > 0 && (
                <CountBadge tone={id === 'problems' ? 'danger' : id === 'console' ? 'muted' : 'muted'}>
                  {count > 99 ? '99+' : count}
                </CountBadge>
              )}
              {id === 'terminal' && terminal?.running && <Dot tone="accent" pulse />}
              {active && <span className="absolute inset-x-1 bottom-0 h-px bg-emerald-400/80" />}
            </button>
          );
        })}

        <div className="flex flex-1 items-center justify-end gap-0.5">
          <button
            type="button"
            onClick={() => copyText(copyAllText())}
            title={`Copy ${activeLabel}`}
            aria-label={`Copy ${activeLabel}`}
            className="flex h-6 w-6 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-studio-text"
          >
            <Copy size={11} />
          </button>
          {tab === 'console' && consoleLogs.length > 0 && (
            <button
              type="button"
              onClick={onClearConsole}
              title="Clear console"
              aria-label="Clear console"
              className="flex h-6 w-6 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-slate-200"
            >
              <Trash2 size={11} />
            </button>
          )}
          {tab === 'terminal' && terminal?.blocks.length > 0 && !terminal.running && (
            <button
              type="button"
              onClick={terminal.clear}
              title="Clear terminal"
              aria-label="Clear terminal"
              className="flex h-6 w-6 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-slate-200"
            >
              <Trash2 size={11} />
            </button>
          )}
          {tab === 'data' && (
            <button
              type="button"
              onClick={onRefreshDb}
              title="Refresh records"
              aria-label="Refresh records"
              className="flex h-6 w-6 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-slate-200"
            >
              <RefreshCw size={11} className={dbLoading ? 'animate-spin' : ''} />
            </button>
          )}
          <IconButton onClick={onToggle} title="Collapse output (Ctrl+`)" aria-label="Collapse output" className="h-6 w-6">
            <ChevronDown size={12} />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto font-mono">
        {tab === 'console' && <ConsoleRows logs={consoleLogs} />}
        {tab === 'problems' && <ProblemRows problems={problems} onOpenProblem={onOpenProblem} />}
        {tab === 'log' && <LogRows history={history} />}
        {tab === 'data' && (
          <DataRows
            project={project}
            rows={dbRows}
            total={dbTotal}
            loading={dbLoading}
            error={dbError}
            onRefresh={onRefreshDb}
          />
        )}
        {tab === 'terminal' && (
          <div className="h-full min-h-0 overflow-hidden">
            {terminal ? (
              <TerminalView terminal={terminal} />
            ) : (
              <EmptyRow>Terminal is starting…</EmptyRow>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
