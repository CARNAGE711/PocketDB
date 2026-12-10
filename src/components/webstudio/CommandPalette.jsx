/**
 * CommandPalette — one keyboard-first surface for commands and quick open.
 * `mode` is decided by the caller: 'commands' (Ctrl+K) or 'files' (Ctrl+P).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FileCode2, Search } from 'lucide-react';
import { Kbd, cx } from './primitives.jsx';

export default function CommandPalette({ mode = 'commands', items, onClose }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const source = needle
      ? items.filter((item) => `${item.label} ${item.detail || ''}`.toLowerCase().includes(needle))
      : items;
    return source.slice(0, 80);
  }, [items, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setIndex(0);
  }, [query, mode]);

  useEffect(() => {
    const row = listRef.current?.querySelector(`[data-index="${index}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const run = (item) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex((value) => (filtered.length ? (value + 1) % filtered.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex((value) => (filtered.length ? (value - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(filtered[index]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex justify-center bg-black/55 px-6 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={onClose}
      role="dialog"
      aria-label={mode === 'files' ? 'Quick open file' : 'Command palette'}
    >
      <div
        className="flex h-fit max-h-[70vh] w-[600px] max-w-full flex-col overflow-hidden rounded-xl border border-studio-lineStrong bg-studio-elevated shadow-2xl shadow-black/50"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-studio-line px-3.5">
          {mode === 'files' ? (
            <FileCode2 size={14} className="shrink-0 text-emerald-400/80" />
          ) : (
            <Search size={14} className="shrink-0 text-studio-faint" />
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={mode === 'files' ? 'Go to file…' : 'Type a command…'}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-100 outline-none placeholder:text-studio-faint"
          />
          <Kbd>esc</Kbd>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1.5">
          {filtered.length === 0 && (
            <p className="px-3.5 py-6 text-center text-[11px] text-studio-faint">
              No matching {mode === 'files' ? 'files' : 'commands'}.
            </p>
          )}
          {filtered.map((item, itemIndex) => {
            const Icon = item.icon || FileCode2;
            const active = itemIndex === index;
            return (
              <button
                key={item.id}
                type="button"
                data-index={itemIndex}
                onMouseEnter={() => setIndex(itemIndex)}
                onClick={() => run(item)}
                className={cx(
                  'flex w-full items-center gap-2.5 px-3.5 py-1.5 text-left text-[12px] transition-colors',
                  active ? 'bg-emerald-500/[0.09] text-slate-100' : 'text-studio-muted hover:bg-studio-hover'
                )}
              >
                <Icon
                  size={13}
                  strokeWidth={1.9}
                  className={cx('shrink-0', active ? 'text-emerald-300/90' : 'text-studio-faint')}
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.detail && (
                  <span className="shrink-0 font-mono text-[10px] text-studio-faint">{item.detail}</span>
                )}
                {active && <CornerDownLeft size={11} className="shrink-0 text-studio-faint" />}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-studio-line px-3.5 py-1.5 text-[9.5px] text-studio-faint">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
          <span className="ml-auto">{filtered.length} result{filtered.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </div>
  );
}
