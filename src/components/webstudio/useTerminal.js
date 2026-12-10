/**
 * useTerminal — renderer state for the integrated, offline shell.
 *
 * The heavy lifting (spawning, process-tree termination, streaming) happens in
 * Electron's main process (`electron/terminal.cjs`). This hook owns the session
 * lifecycle for the currently opened project, command history and the output
 * blocks rendered by the terminal view component.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';

const MAX_BLOCKS = 80;
const MAX_OUTPUT_CHARS = 180000;

/* eslint-disable-next-line no-control-regex */
const ANSI_RE = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Turn raw PTY-ish output into plain text the DOM can render. */
export function cleanTerminalText(input) {
  let text = String(input ?? '')
    .replace(ANSI_RE, '')
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '')
    .replace(/\r\n/g, '\n');

  // Progress bars rewrite a line with \r. Keep only the newest frame.
  text = text
    .split('\n')
    .map((line) => {
      const index = line.lastIndexOf('\r');
      return index >= 0 ? line.slice(index + 1) : line;
    })
    .join('\n');

  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function pushChunk(block, chunk) {
  const chunks = [...block.chunks, chunk];
  let total = chunks.reduce((sum, item) => sum + item.text.length, 0);
  while (total > MAX_OUTPUT_CHARS && chunks.length > 1) {
    total -= chunks[0].text.length;
    chunks.shift();
  }
  if (chunks.length === 1 && chunks[0].text.length > MAX_OUTPUT_CHARS) {
    chunks[0] = { ...chunks[0], text: chunks[0].text.slice(-MAX_OUTPUT_CHARS) };
  }
  return { ...block, chunks };
}

function appendToRunning(blocks, stream, text) {
  const index = blocks.map((block) => block.status).lastIndexOf('running');
  if (index < 0) {
    return [
      ...blocks,
      {
        key: `note-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        command: '',
        cwd: '',
        status: 'done',
        code: 0,
        chunks: [{ stream, text }],
      },
    ];
  }
  const next = [...blocks];
  next[index] = pushChunk(next[index], { stream, text });
  return next;
}

export default function useTerminal({ cwd: cwdProp = '', active = false }) {
  const [blocks, setBlocks] = useState([]);
  const [cwd, setCwd] = useState(cwdProp || '');
  const [session, setSession] = useState(null);
  const [runningCommand, setRunningCommand] = useState(null);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);

  const sessionRef = useRef(null);
  const sessionPromiseRef = useRef(null);
  const generationRef = useRef(0);
  const cwdRef = useRef(cwdProp || '');
  const runningRef = useRef(null);
  runningRef.current = runningCommand;

  const disposeSession = useCallback(() => {
    const current = sessionRef.current;
    sessionRef.current = null;
    sessionPromiseRef.current = null;
    setSession(null);
    if (current) api.terminalDispose(current.id).catch(() => {});
  }, []);

  /* A different project folder means a different shell workspace. */
  useEffect(() => {
    generationRef.current += 1;
    cwdRef.current = cwdProp || '';
    setCwd(cwdProp || '');
    setBlocks([]);
    setRunningCommand(null);
    setError(null);
    disposeSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwdProp]);

  useEffect(() => () => {
    generationRef.current += 1;
    disposeSession();
  }, [disposeSession]);

  const ensureSession = useCallback(async () => {
    if (sessionRef.current) return sessionRef.current;
    if (!sessionPromiseRef.current) {
      const generation = generationRef.current;
      sessionPromiseRef.current = api
        .terminalCreate(cwdRef.current || undefined)
        .then((created) => {
          if (generationRef.current !== generation) {
            api.terminalDispose(created.id).catch(() => {});
            throw new Error('The terminal workspace changed. Try again.');
          }
          sessionRef.current = created;
          setSession(created);
          if (created.cwd) {
            cwdRef.current = created.cwd;
            setCwd(created.cwd);
          }
          return created;
        })
        .catch((err) => {
          sessionPromiseRef.current = null;
          setError(err.message);
          throw err;
        });
    }
    return sessionPromiseRef.current;
  }, []);

  useEffect(() => {
    if (!active) return;
    ensureSession().catch(() => {});
  }, [active, cwdProp, ensureSession]);

  const handleEvent = useCallback((event) => {
    if (!event || !event.id) return;
    // Ignore late output from a terminal that belonged to a previous folder.
    if (!sessionRef.current) return;
    if (event.id !== sessionRef.current.id) return;

    if (event.type === 'clear') {
      setBlocks([]);
      return;
    }
    if (event.type === 'cwd') {
      cwdRef.current = event.cwd;
      setCwd(event.cwd);
      return;
    }
    if (event.type === 'start') {
      const key = `run-${event.at || Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setRunningCommand({ command: event.command, builtin: Boolean(event.builtin) });
      setBlocks((prev) => [
        ...prev.slice(-(MAX_BLOCKS - 1)),
        {
          key,
          command: event.command,
          cwd: event.cwd || cwdRef.current,
          status: 'running',
          code: null,
          chunks: [],
        },
      ]);
      return;
    }
    if (event.type === 'data') {
      const text = cleanTerminalText(event.text);
      if (!text) return;
      setBlocks((prev) => appendToRunning(prev, event.stream === 'stderr' ? 'stderr' : 'stdout', text));
      return;
    }
    if (event.type === 'system') {
      const text = cleanTerminalText(event.text);
      if (text) setBlocks((prev) => appendToRunning(prev, 'system', text.endsWith('\n') ? text : `${text}\n`));
      return;
    }
    if (event.type === 'error') {
      const text = cleanTerminalText(event.text || 'Command failed.');
      if (text) setBlocks((prev) => appendToRunning(prev, 'stderr', `${text}\n`));
      return;
    }
    if (event.type === 'exit') {
      setRunningCommand(null);
      setBlocks((prev) => {
        const index = prev.map((block) => block.status).lastIndexOf('running');
        if (index < 0) return prev;
        const next = [...prev];
        next[index] = {
          ...next[index],
          status: 'done',
          code: event.code,
          signal: event.signal || null,
          stopped: Boolean(event.stopped),
          durationMs: event.durationMs || 0,
        };
        return next;
      });
    }
  }, []);

  useEffect(() => api.onTerminalEvent(handleEvent), [handleEvent]);

  const run = useCallback(
    async (input) => {
      const command = String(input ?? '').trim();
      if (!command) return;

      // While a process runs, Enter forwards the line to its stdin instead of
      // starting a second command (same muscle memory as a real terminal).
      if (runningRef.current) {
        const current = sessionRef.current;
        if (current) await api.terminalInput(current.id, `${command}\r\n`).catch(() => {});
        return;
      }

      try {
        const current = await ensureSession();
        setError(null);
        if (!/^(clear|cls)$/i.test(command)) {
          setHistory((prev) => [...prev.filter((item) => item !== command).slice(-49), command]);
        }
        const result = await api.terminalRun(current.id, command);
        if (result && result.started === false && result.error) setError(result.error);
      } catch (err) {
        setError(err.message);
      }
    },
    [ensureSession]
  );

  const sendInput = useCallback(async (text) => {
    const current = sessionRef.current;
    if (!current) return false;
    try {
      const result = await api.terminalInput(current.id, text);
      return Boolean(result && result.ok);
    } catch {
      return false;
    }
  }, []);

  const stop = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      await api.terminalStop(current.id);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const clear = useCallback(() => {
    setBlocks([]);
    const current = sessionRef.current;
    if (current) api.terminalClear(current.id).catch(() => {});
  }, []);

  return {
    blocks,
    cwd,
    session,
    shell: session?.shell || '',
    platform: session?.platform || '',
    running: Boolean(runningCommand),
    runningCommand,
    history,
    error,
    run,
    sendInput,
    stop,
    clear,
  };
}
