/**
 * PocketDB integrated terminal.
 *
 * A dependency-free, line-oriented shell runner living in the Electron main
 * process. Each command is spawned in the session's working directory and its
 * stdout/stderr are streamed to the renderer over IPC. Long-running processes
 * (Vite, CRA, Next, test watchers) stay alive until Stop is pressed; the whole
 * process tree is terminated, not just the shell wrapper.
 *
 * Why not a PTY? The app ships without native modules so the installer stays a
 * single, unsigned executable. This runner covers the requested workflow —
 * `npm run dev`, `npm test`, `git status`, local CLIs — and keeps every byte on
 * the machine.
 */
'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_COMMAND_LENGTH = 8000;

function isDirectory(value) {
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function createTerminalManager({ defaultCwd = process.cwd() } = {}) {
  const sessions = new Map();
  let sequence = 0;

  function emit(session, payload) {
    const sender = session.sender;
    if (!sender) return;
    try {
      if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return;
      sender.send('terminal:event', { ...payload, id: session.id, at: Date.now() });
    } catch {
      /* window closed mid-command */
    }
  }

  function resolveCwd(input) {
    const candidate = input ? path.resolve(String(input)) : defaultCwd;
    if (!isDirectory(candidate)) {
      throw new Error(`Terminal folder does not exist: ${candidate}`);
    }
    return candidate;
  }

  function shellName() {
    if (process.platform === 'win32') return process.env.ComSpec || 'cmd.exe';
    return process.env.SHELL || '/bin/sh';
  }

  function create({ cwd, sender } = {}) {
    const resolved = resolveCwd(cwd);
    const id = `term_${Date.now().toString(36)}_${++sequence}`;
    const session = {
      id,
      cwd: resolved,
      sender: sender || null,
      child: null,
      startedAt: null,
      command: null,
    };
    sessions.set(id, session);
    return {
      id,
      cwd: resolved,
      shell: shellName(),
      platform: process.platform,
    };
  }

  function get(id) {
    const session = sessions.get(id);
    if (!session) throw new Error('Terminal session was closed. Reopen the terminal.');
    return session;
  }

  function setCwd(id, cwd) {
    const session = get(id);
    session.cwd = resolveCwd(cwd);
    emit(session, { type: 'cwd', cwd: session.cwd });
    return { cwd: session.cwd };
  }

  function clear(id) {
    const session = get(id);
    emit(session, { type: 'clear' });
    return { ok: true };
  }

  function builtin(session, command) {
    const lower = command.toLowerCase();

    if (lower === 'clear' || lower === 'cls') {
      emit(session, { type: 'clear' });
      return true;
    }

    if (lower === 'pwd') {
      emit(session, { type: 'start', command: 'pwd', cwd: session.cwd, builtin: true });
      emit(session, { type: 'data', stream: 'stdout', text: `${session.cwd}\n` });
      emit(session, { type: 'exit', code: 0, signal: null, durationMs: 0, builtin: true });
      return true;
    }

    const cdMatch = /^cd(?:\s+(.*))?$/i.exec(command);
    if (cdMatch) {
      const raw = (cdMatch[1] || '').trim().replace(/^["']|["']$/g, '');
      const target = raw && raw !== '~'
        ? path.resolve(session.cwd, raw)
        : process.env.USERPROFILE || process.env.HOME || session.cwd;
      if (!isDirectory(target)) {
        emit(session, { type: 'start', command, cwd: session.cwd, builtin: true });
        emit(session, { type: 'data', stream: 'stderr', text: `Directory not found: ${target}\n` });
        emit(session, { type: 'exit', code: 1, signal: null, durationMs: 0, builtin: true });
        return true;
      }
      session.cwd = target;
      emit(session, { type: 'start', command, cwd: target, builtin: true });
      emit(session, { type: 'cwd', cwd: target });
      emit(session, { type: 'exit', code: 0, signal: null, durationMs: 0, builtin: true });
      return true;
    }

    if (lower === 'exit') {
      emit(session, { type: 'start', command, cwd: session.cwd, builtin: true });
      emit(session, { type: 'data', stream: 'stdout', text: 'The PocketDB terminal stays open; use Stop to end a command.\n' });
      emit(session, { type: 'exit', code: 0, signal: null, durationMs: 0, builtin: true });
      return true;
    }

    return false;
  }

  function run({ id, command }) {
    const session = get(id);
    if (session.child) {
      throw new Error('A command is already running. Stop it before starting another.');
    }
    const trimmed = String(command ?? '').trim();
    if (!trimmed) return { started: false };
    if (trimmed.length > MAX_COMMAND_LENGTH) {
      throw new Error(`Command is too long (max ${MAX_COMMAND_LENGTH} characters).`);
    }
    if (builtin(session, trimmed)) return { started: true, builtin: true };

    const env = { ...process.env };
    delete env.NO_COLOR;
    env.FORCE_COLOR = '1';
    env.COLORTERM = 'truecolor';
    env.TERM = env.TERM || 'xterm-256color';
    env.npm_config_color = 'always';

    const isWindows = process.platform === 'win32';
    const shellCommand = isWindows ? `chcp 65001>nul & ${trimmed}` : trimmed;
    let child;
    try {
      child = spawn(shellCommand, {
        cwd: session.cwd,
        shell: isWindows ? true : shellName(),
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        // POSIX: put the shell in its own process group so Stop can signal the
        // whole tree (npm → node → Vite). Windows uses taskkill /T instead.
        detached: !isWindows,
      });
    } catch (err) {
      emit(session, { type: 'start', command: trimmed, cwd: session.cwd });
      emit(session, { type: 'error', text: err.message });
      emit(session, { type: 'exit', code: -1, signal: null, durationMs: 0 });
      return { started: false, error: err.message };
    }

    session.child = child;
    session.startedAt = Date.now();
    session.command = trimmed;
    emit(session, { type: 'start', command: trimmed, cwd: session.cwd });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (text) => emit(session, { type: 'data', stream: 'stdout', text }));
    child.stderr.on('data', (text) => emit(session, { type: 'data', stream: 'stderr', text }));

    let reportedError = false;
    child.on('error', (err) => {
      reportedError = true;
      emit(session, { type: 'error', text: err.message });
    });

    child.on('close', (code, signal) => {
      const durationMs = Date.now() - (session.startedAt || Date.now());
      const stopped = Boolean(child.pocketdbStopped);
      if (session.child === child) {
        session.child = null;
        session.startedAt = null;
        session.command = null;
      }
      emit(session, {
        type: 'exit',
        code: code === null ? (signal ? 1 : 0) : code,
        signal: signal || null,
        stopped,
        durationMs,
      });
      if (reportedError && code === null && !signal) {
        // The error event already carried the useful message.
      }
    });

    return { started: true, pid: child.pid };
  }

  function input({ id, data }) {
    const session = get(id);
    if (!session.child || !session.child.stdin || session.child.stdin.destroyed) {
      return { ok: false, reason: 'no-process' };
    }
    try {
      session.child.stdin.write(String(data ?? ''));
      return { ok: true };
    } catch {
      return { ok: false, reason: 'closed' };
    }
  }

  function stop({ id }) {
    const session = get(id);
    const child = session.child;
    if (!child) return { stopped: false };
    child.pocketdbStopped = true;
    emit(session, { type: 'system', text: 'Stopping command…' });

    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          /* already gone */
        }
      }
    }
    return { stopped: true };
  }

  function dispose({ id }) {
    const session = sessions.get(id);
    if (!session) return { ok: true };
    if (session.child) {
      try {
        if (process.platform === 'win32') {
          execFile('taskkill', ['/pid', String(session.child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
          try {
            process.kill(-session.child.pid, 'SIGKILL');
          } catch {
            session.child.kill('SIGKILL');
          }
        }
      } catch {
        /* already gone */
      }
    }
    session.sender = null;
    sessions.delete(id);
    return { ok: true };
  }

  function shutdownAll() {
    for (const id of [...sessions.keys()]) dispose({ id });
  }

  return { create, run, input, stop, dispose, setCwd, clear, shutdownAll };
}

module.exports = { createTerminalManager };
