/**
 * TerminalView — the integrated shell surface inside the output drawer.
 *
 * Line-oriented on purpose: it renders command blocks, streams stdout/stderr,
 * forwards input to a running process and offers Stop/Clear. No native PTY is
 * required, so the single-file installer stays intact.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2, Play, Square, Trash2 } from 'lucide-react';
import { formatMs } from './helpers.js';
import { cx } from './primitives.jsx';

function PromptRow({ block }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="shrink-0 text-emerald-400">❯</span>
      <span className="min-w-0 break-all text-slate-200">{block.command}</span>
      {block.status === 'running' && <Loader2 size={10} className="shrink-0 animate-spin text-emerald-400" />}
      {block.status === 'done' && block.stopped && (
        <span className="shrink-0 text-[9px] text-amber-300/80">stopped</span>
      )}
      {block.status === 'done' && !block.stopped && block.code !== 0 && (
        <span className="shrink-0 text-[9px] text-rose-300/90">exit {block.code}</span>
      )}
      {block.status === 'done' && !block.stopped && block.durationMs > 150 && (
        <span className="shrink-0 text-[9px] text-studio-faint/70">{formatMs(block.durationMs)}</span>
      )}
    </div>
  );
}

export default function TerminalView({ terminal }) {
  const [value, setValue] = useState('');
  const [historyIndex, setHistoryIndex] = useState(-1);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [terminal.blocks, terminal.running]);

  const submit = () => {
    const text = value;
    setValue('');
    setHistoryIndex(-1);
    if (!text.trim()) return;
    terminal.run(text);
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'ArrowUp' && !terminal.running && terminal.history.length) {
      event.preventDefault();
      const next = historyIndex < 0 ? terminal.history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setValue(terminal.history[next] || '');
      return;
    }
    if (event.key === 'ArrowDown' && !terminal.running && historyIndex >= 0) {
      event.preventDefault();
      const next = historyIndex + 1;
      if (next >= terminal.history.length) {
        setHistoryIndex(-1);
        setValue('');
      } else {
        setHistoryIndex(next);
        setValue(terminal.history[next] || '');
      }
      return;
    }
    if (event.key === 'c' && event.ctrlKey && terminal.running && !value) {
      event.preventDefault();
      terminal.stop();
      return;
    }
    if (event.key === 'l' && event.ctrlKey) {
      event.preventDefault();
      terminal.clear();
    }
  };

  const promptCwd = terminal.cwd || '~';

  return (
    <div className="flex h-full min-h-0 flex-col bg-studio-pane">
      <div className="flex h-6 shrink-0 items-center gap-2 border-b border-studio-line/70 px-3 text-[9px] text-studio-faint">
        <span className="truncate font-mono" title={terminal.cwd || undefined} data-testid="terminal-cwd">
          {promptCwd}
        </span>
        {terminal.shell && (
          <span className="ml-auto shrink-0 font-mono uppercase tracking-[0.08em] text-studio-faint/60">
            {terminal.shell}
          </span>
        )}
        {terminal.running && (
          <span className="flex shrink-0 items-center gap-1 text-emerald-300/90">
            <Loader2 size={9} className="animate-spin" /> running
          </span>
        )}
      </div>

      <div
        ref={scrollRef}
        data-testid="terminal-output"
        className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[10.5px] leading-[16px]"
      >
        {terminal.blocks.length === 0 ? (
          <div className="py-3 text-[10.5px] text-studio-faint">
            <p>Integrated terminal — runs on this machine, fully offline.</p>
            <p className="mt-1">
              Try <span className="font-mono text-emerald-300/90">npm run dev</span>,{' '}
              <span className="font-mono text-emerald-300/90">npm test</span>,{' '}
              <span className="font-mono text-emerald-300/90">git status</span> or{' '}
              <span className="font-mono text-emerald-300/90">ls</span>. The working folder is the
              imported React project when one is open.
            </p>
          </div>
        ) : (
          terminal.blocks.map((block) => (
            <div key={block.key} className="mb-1.5 last:mb-0">
              {block.command && <PromptRow block={block} />}
              {block.chunks.length > 0 && (
                <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono">
                  {block.chunks.map((chunk, index) => (
                    <span
                      key={`${block.key}-chunk-${index}`}
                      className={
                        chunk.stream === 'stderr'
                          ? 'text-rose-300/90'
                          : chunk.stream === 'system'
                            ? 'text-sky-300/80'
                            : 'text-studio-muted'
                      }
                    >
                      {chunk.text}
                    </span>
                  ))}
                </pre>
              )}
            </div>
          ))
        )}
      </div>

      {terminal.error && (
        <div className="shrink-0 border-t border-rose-500/20 bg-rose-500/[0.06] px-3 py-1 text-[9.5px] text-rose-300">
          {terminal.error}
        </div>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="flex h-8 shrink-0 items-center gap-1.5 border-t border-studio-line bg-studio-elevated px-2"
      >
        <ChevronRight size={11} className="shrink-0 text-emerald-400" />
        <span
          className="hidden max-w-[160px] shrink-0 truncate font-mono text-[9px] text-studio-faint sm:block"
          title={terminal.cwd || undefined}
        >
          {promptCwd}
        </span>
        <input
          ref={inputRef}
          data-testid="terminal-input"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setHistoryIndex(-1);
          }}
          onKeyDown={onKeyDown}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          placeholder={
            terminal.running
              ? 'Command is running — Enter sends the line to its stdin'
              : 'Type a command and press Enter'
          }
          aria-label="Terminal command"
          className="min-w-0 flex-1 border-0 bg-transparent px-1 font-mono text-[11px] text-slate-100 placeholder:text-studio-faint/70 focus:outline-none"
        />
        {terminal.running ? (
          <button
            type="button"
            onClick={terminal.stop}
            data-testid="terminal-stop"
            title="Stop the running command (process tree)"
            className="flex h-5 shrink-0 items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 text-[9.5px] text-rose-200 transition-colors hover:bg-rose-500/20"
          >
            <Square size={8} fill="currentColor" /> Stop
          </button>
        ) : (
          <button
            type="submit"
            data-testid="terminal-run"
            title="Run command (Enter)"
            aria-label="Run terminal command"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-emerald-300"
          >
            <Play size={10} fill="currentColor" />
          </button>
        )}
        <button
          type="button"
          onClick={terminal.clear}
          title="Clear terminal"
          aria-label="Clear terminal"
          className={cx(
            'flex h-5 w-5 shrink-0 items-center justify-center rounded text-studio-faint transition-colors hover:bg-studio-hover hover:text-slate-200'
          )}
        >
          <Trash2 size={10} />
        </button>
      </form>
    </div>
  );
}
