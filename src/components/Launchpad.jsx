/**
 * Launchpad — PocketDB's first page.
 *
 * A two-pane desktop shell: a calm workspace rail on the left and a spacious
 * canvas with the quick-connect hero, saved connections and the offline Web
 * Studio entry point. The native window frame (and its standard controls)
 * stays in place; this surface owns everything below it.
 */
import {
  ArrowRight, Check, ChevronRight, Code2, Database, Files, FolderOpen, HardDrive,
  Loader2, Pencil, Play, Plus, Search, Settings2, ShieldCheck, Sparkles,
  Star, Trash2, WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { pathToPocketUri, pocketUriToPath } from '../lib/utils.js';
import { Banner, Button, ColorSelect, Kbd, Modal, Switch } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';
import markUrl from '../assets/mark.png';

const EXAMPLE_URI = 'pocketdb:///C:/Users/me/pocketdb-data';
const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
    ? '⌘'
    : 'Ctrl';

/* ---------------------------- small pieces ---------------------------- */

function BrandMark({ size = 36, glow = true }) {
  return (
    <span
      className="relative flex shrink-0 items-center justify-center rounded-xl border border-brand-500/20 bg-ink-950/70"
      style={{ width: size + 14, height: size + 14 }}
    >
      {glow && (
        <span className="absolute inset-1 rounded-xl bg-brand-500/15 blur-xl" aria-hidden />
      )}
      <img
        src={markUrl}
        alt=""
        aria-hidden
        className="pointer-events-none relative max-w-none select-none object-contain"
        style={{
          width: size * 1.15,
          height: size * 1.15,
          filter: glow ? 'drop-shadow(0 0 14px rgba(20, 184, 166, 0.42))' : undefined,
        }}
      />
    </span>
  );
}

function RailItem({ icon: Icon, label, detail, shortcut, active, onClick, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      className={`group relative flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        active
          ? 'bg-brand-500/10 text-slate-100'
          : 'text-slate-400 hover:bg-ink-800/70 hover:text-slate-200'
      }`}
    >
      {active && (
        <span className="absolute bottom-2 left-0 top-2 w-0.5 rounded-r-full bg-brand-400" />
      )}
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
          active
            ? 'border-brand-500/25 bg-brand-500/10 text-brand-300'
            : 'border-ink-700/80 bg-ink-900/60 text-slate-500 group-hover:text-slate-300'
        }`}
      >
        <Icon size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-medium">{label}</span>
        <span className="mt-0.5 block truncate text-[10px] text-slate-600">{detail}</span>
      </span>
      {shortcut ? (
        <span className="shrink-0 rounded border border-ink-700 bg-ink-950/70 px-1.5 py-0.5 font-mono text-[9px] text-slate-600">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}

function CommandTrigger({ onOpen }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Quick search and commands (${MOD_KEY}+K)`}
      className="group flex h-8 w-full max-w-[300px] items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/70 px-2.5 text-left text-[11px] text-slate-500 transition-colors hover:border-ink-600 hover:bg-ink-900 hover:text-slate-300"
    >
      <Search size={13} className="shrink-0 text-slate-600 group-hover:text-brand-400" />
      <span className="min-w-0 flex-1 truncate">Search or run a command…</span>
      <span className="flex shrink-0 items-center gap-1">
        <Kbd>{MOD_KEY}</Kbd>
        <Kbd>K</Kbd>
      </span>
    </button>
  );
}

function ConnectionCard({ connection, busy, onConnect, onEdit, onDelete }) {
  return (
    <article className="group flex min-w-0 flex-col rounded-xl border border-ink-700 bg-ink-900/75 p-4 transition-all hover:-translate-y-px hover:border-ink-600 hover:bg-ink-900 hover:shadow-[0_10px_30px_-18px_rgba(0,0,0,0.9)]">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{
              backgroundColor: connection.color || '#14b8a6',
              boxShadow: `0 0 10px ${connection.color || '#14b8a6'}55`,
            }}
          />
          <h3 className="truncate text-[13px] font-semibold text-slate-200">{connection.name}</h3>
          {connection.favorite && (
            <Star size={11} className="shrink-0 fill-amber-400/20 text-amber-400" />
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-medium text-emerald-300/90">
          <span className="h-1 w-1 rounded-full bg-emerald-400" />
          Ready
        </span>
      </div>

      <div className="mt-3 flex min-w-0 items-start gap-2 rounded-lg border border-ink-700/60 bg-ink-950/55 px-2.5 py-2">
        <FolderOpen size={12} className="mt-0.5 shrink-0 text-slate-600" />
        <code className="min-w-0 break-all font-mono text-[10.5px] leading-[1.55] text-slate-500">
          {connection.uri}
        </code>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-ink-700/60 pt-2.5">
        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-700">
          local directory
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onConnect(connection)}
            disabled={busy}
            title={`Connect to ${connection.name}`}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-brand-300 transition-colors hover:bg-brand-500/10 disabled:opacity-40"
          >
            <Play size={10} /> Connect
          </button>
          <button
            type="button"
            onClick={() => onEdit(connection)}
            title={`Edit ${connection.name}`}
            aria-label={`Edit ${connection.name}`}
            className="rounded-md p-1.5 text-slate-600 transition-colors hover:bg-ink-700 hover:text-slate-200"
          >
            <Pencil size={11} />
          </button>
          <button
            type="button"
            onClick={(e) => onDelete(e, connection)}
            title={`Delete ${connection.name}`}
            aria-label={`Delete ${connection.name}`}
            className="rounded-md p-1.5 text-slate-600 transition-colors hover:bg-rose-500/10 hover:text-rose-400"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>
    </article>
  );
}

function ShortcutRow({ keys, label }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-xs text-slate-400">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.map((key) => (
          <Kbd key={key}>{key}</Kbd>
        ))}
      </span>
    </div>
  );
}

/* ------------------------------- screen ------------------------------- */

export default function Launchpad({
  initialUri,
  initialError,
  appVersion = '',
  onConnected,
  onWebStudio,
  onOpenFiles,
}) {
  const [saved, setSaved] = useState([]);
  const [search, setSearch] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [settingsError, setSettingsError] = useState(null);

  /* quick connect */
  const [quickUri, setQuickUri] = useState(initialUri || '');
  const quickRef = useRef(null);

  /* form state */
  const [uri, setUri] = useState(initialUri || '');
  const [editUri, setEditUri] = useState(true);
  const [dir, setDir] = useState(() => pocketUriToPath(initialUri || ''));
  const [name, setName] = useState('');
  const [color, setColor] = useState(null);
  const [favorite, setFavorite] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [error, setError] = useState(initialError || null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listConnections().then(setSaved).catch(() => {});
  }, []);

  /* favorites first, then alphabetical */
  const sorted = useMemo(
    () =>
      [...saved].sort((a, b) => {
        const fa = a.favorite ? 0 : 1;
        const fb = b.favorite ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return a.name.localeCompare(b.name);
      }),
    [saved]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((c) => `${c.name} ${c.uri}`.toLowerCase().includes(q));
  }, [sorted, search]);

  /* --------------------------- actions --------------------------- */

  const connect = async (conn, { save = false } = {}) => {
    setError(null);
    if (!conn.uri) {
      setError('Enter a connection string, e.g. ' + EXAMPLE_URI);
      return;
    }
    setBusy(true);
    try {
      if (save) {
        await api.saveConnection(conn);
        setSaved(await api.listConnections());
      }
      const info = await api.connectEngine(conn.uri, passphrase.trim() || undefined);
      setPassphrase('');
      onConnected({ info, conn });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const connectDefault = () => {
    if (!initialUri) return;
    setQuickUri(initialUri);
    connect({ name: 'Local data directory', color: null, favorite: false, uri: initialUri });
  };

  /* open Web Studio on a database — connects if needed */
  const openWebStudio = async (uri) => {
    setError(null);
    if (!uri) {
      setError('Enter a connection string first, e.g. ' + EXAMPLE_URI);
      return;
    }
    setBusy(true);
    try {
      const info = await api.connectEngine(uri, passphrase.trim() || undefined);
      setPassphrase('');
      onWebStudio({ info, conn: { name: 'Web studio', uri } });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  /* connect, then jump straight to the local files vault */
  const openLocalFiles = async (uri) => {
    setError(null);
    if (!uri) {
      setError('Enter a connection string first, e.g. ' + EXAMPLE_URI);
      return;
    }
    if (!onOpenFiles) {
      setError('Local Files is unavailable in this build.');
      return;
    }
    setBusy(true);
    try {
      const info = await api.connectEngine(uri, passphrase.trim() || undefined);
      setPassphrase('');
      onOpenFiles({ info, conn: { name: 'Local files', uri } });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const browse = async (apply) => {
    try {
      const picked = await api.pickDirectory();
      if (!picked) return;
      apply(picked);
    } catch (err) {
      setError(err.message);
    }
  };

  const openNew = () => {
    setEditingId(null);
    setUri('');
    setDir('');
    setName('');
    setColor(null);
    setFavorite(false);
    setPassphrase('');
    setShowAdvanced(false);
    setEditUri(true);
    setError(null);
    setSheetOpen(true);
  };

  const openEdit = (connection) => {
    setEditingId(connection.id);
    setUri(connection.uri);
    setDir(pocketUriToPath(connection.uri));
    setName(connection.name);
    setColor(connection.color || null);
    setFavorite(Boolean(connection.favorite));
    setPassphrase('');
    setShowAdvanced(false);
    setEditUri(true);
    setError(null);
    setSheetOpen(true);
  };

  const buildConnection = () => ({
    id: editingId || undefined,
    name: name.trim() || 'Local data directory',
    color,
    favorite,
    uri: uri.trim(),
  });

  const saveOnly = async () => {
    setError(null);
    try {
      await api.saveConnection(buildConnection());
      setSaved(await api.listConnections());
      setSheetOpen(false);
    } catch (err) {
      setError(err.message);
    }
  };

  const forget = async (e, conn) => {
    e.stopPropagation();
    try {
      await api.deleteConnection(conn.id);
      setSaved(await api.listConnections());
    } catch (err) {
      setError(err.message);
    }
  };

  const openDirectory = async () => {
    setSettingsError(null);
    try {
      await api.openDataFolder(pocketUriToPath(quickUri || initialUri || '') || undefined);
    } catch (err) {
      setSettingsError(err.message);
    }
  };

  const useSettingsDirectory = () => {
    setQuickUri(initialUri || '');
    setSettingsOpen(false);
    requestAnimationFrame(() => quickRef.current?.focus());
  };

  const focusQuickConnect = () => {
    requestAnimationFrame(() => quickRef.current?.focus());
  };

  /* keyboard: Ctrl/Cmd+K palette and Alt+8 Web Studio, even before connecting */
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === '8') {
        e.preventDefault();
        if (!busy) openWebStudio(quickUri || initialUri || '');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* local command palette — connections plus launchpad actions */
  const commandItems = [
    {
      id: 'act:new-connection',
      group: 'Actions',
      icon: Plus,
      label: 'New connection',
      keywords: 'create add saved directory',
      run: openNew,
    },
    {
      id: 'act:browse',
      group: 'Actions',
      icon: FolderOpen,
      label: 'Browse for a data folder',
      keywords: 'pick choose directory path',
      run: () => browse((picked) => setQuickUri(pathToPocketUri(picked))),
    },
    {
      id: 'act:default',
      group: 'Actions',
      icon: HardDrive,
      label: 'Use the default directory',
      keywords: initialUri || 'default local data',
      run: connectDefault,
    },
    {
      id: 'act:web',
      group: 'Workspace',
      icon: Code2,
      label: 'Open Web Studio',
      keywords: 'react monaco esbuild preview',
      run: () => openWebStudio(quickUri || initialUri || ''),
    },
    {
      id: 'act:files',
      group: 'Workspace',
      icon: Files,
      label: 'Open Local Files',
      keywords: 'binary vault uploads',
      run: () => openLocalFiles(quickUri || initialUri || ''),
    },
    {
      id: 'act:settings',
      group: 'Workspace',
      icon: Settings2,
      label: 'Workspace settings',
      keywords: 'preferences defaults offline version',
      run: () => setSettingsOpen(true),
    },
    ...sorted.map((c) => ({
      id: `connection:${c.id}`,
      group: 'Connections',
      icon: Play,
      label: c.name,
      keywords: c.uri,
      run: () => connect(c),
    })),
  ];

  /* ------------------------------ render -------------------------- */

  return (
    <div className="flex h-full min-h-0 bg-[#0b0f14] text-slate-200">
      {/* ---------------------------- rail ---------------------------- */}
      <aside className="flex h-full w-[228px] shrink-0 flex-col border-r border-ink-700 bg-[#090d12]">
        <div className="flex items-center gap-2.5 px-4 pb-6 pt-5">
          <BrandMark size={26} glow={false} />
          <div className="min-w-0">
            <p className="text-[13px] font-semibold tracking-tight text-slate-100">PocketDB</p>
            <p className="mt-0.5 font-mono text-[8.5px] uppercase tracking-[0.22em] text-slate-600">
              Studio
            </p>
          </div>
          <span className="ml-auto rounded border border-ink-700 px-1.5 py-0.5 font-mono text-[8.5px] text-slate-600">
            v{appVersion || '1.3.0'}
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col px-2.5">
          <p className="px-2 pb-2 font-mono text-[9px] uppercase tracking-[0.18em] text-slate-600">
            Workspace
          </p>
          <nav className="space-y-0.5" aria-label="Workspace">
            <RailItem
              icon={Database}
              label="Connections"
              detail="Local data directories"
              active={!settingsOpen}
              onClick={focusQuickConnect}
            />
            <RailItem
              icon={Code2}
              label="Web Studio"
              detail="Offline React apps"
              shortcut="Alt 8"
              onClick={() => openWebStudio(quickUri || initialUri || '')}
              disabled={busy}
            />
            <RailItem
              icon={Files}
              label="Local Files"
              detail="Binary storage vault"
              onClick={() => openLocalFiles(quickUri || initialUri || '')}
              disabled={busy}
            />
            <RailItem
              icon={Settings2}
              label="Settings"
              detail="Defaults & shortcuts"
              active={settingsOpen}
              onClick={() => setSettingsOpen(true)}
            />
          </nav>

          <div className="mt-5 rounded-xl border border-ink-700/70 bg-ink-900/35 p-3">
            <div className="flex items-center gap-2">
              <ShieldCheck size={12} className="text-brand-400" />
              <p className="text-[10.5px] font-medium text-slate-300">Private by default</p>
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-slate-600">
              Documents are plain NDJSON files on this machine. Nothing is uploaded.
            </p>
          </div>

          <div className="mt-auto">
            <div className="border-t border-ink-700/70 px-2 py-4">
              <div className="flex items-center gap-2">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/40" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
                </span>
                <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-300/80">
                  Offline ready
                </span>
              </div>
              <p className="mt-2 font-mono text-[9.5px] text-slate-600">
                Offline · ndjson · v{appVersion || '1.3.0'}
              </p>
              <p className="mt-1.5 text-[9.5px] leading-relaxed text-slate-700">
                No cloud. No telemetry. Your workspace stays on this disk.
              </p>
            </div>
          </div>
        </div>
      </aside>

      {/* --------------------------- workspace -------------------------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-ink-700 bg-[#0b0f14]/95 px-5 lg:px-7">
          <div className="flex min-w-0 items-center gap-2 text-[11px]">
            <HardDrive size={13} className="shrink-0 text-slate-600" />
            <span className="text-slate-500">Workspace</span>
            <ChevronRight size={11} className="shrink-0 text-slate-700" />
            <span className="font-medium text-slate-200">Connections</span>
            <span className="ml-1 hidden rounded-full border border-ink-700 bg-ink-900 px-2 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.15em] text-slate-600 md:inline">
              launchpad
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <CommandTrigger onOpen={() => setPaletteOpen(true)} />
            <span className="hidden h-5 w-px bg-ink-700 sm:block" />
            <span className="hidden items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-slate-600 sm:flex">
              <WifiOff size={11} className="text-emerald-500/70" />
              local only
            </span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_at_top_left,rgba(20,184,166,0.045),transparent_42%)]">
          <div className="mx-auto w-full max-w-[1120px] px-5 py-6 lg:px-8 lg:py-8">
            {error && !sheetOpen && (
              <div className="mb-4">
                <Banner onClose={() => setError(null)}>{error}</Banner>
              </div>
            )}

            {/* hero / quick connect */}
            <section className="relative overflow-hidden rounded-2xl border border-ink-700 bg-[linear-gradient(135deg,#101720_0%,#0d131b_68%,#0b1017_100%)] shadow-[0_24px_60px_-40px_rgba(0,0,0,1)]">
              <div
                className="pointer-events-none absolute -left-24 -top-28 h-72 w-72 rounded-full bg-brand-500/[0.075] blur-3xl"
                aria-hidden
              />
              <div
                className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-brand-400/40 to-transparent"
                aria-hidden
              />
              <div className="relative p-5 lg:p-6">
                <div className="flex flex-wrap items-start justify-between gap-5">
                  <div className="flex min-w-0 items-center gap-4">
                    <BrandMark size={38} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                        <h1 className="text-[19px] font-semibold tracking-tight text-slate-50">
                          PocketDB
                        </h1>
                        <span className="text-slate-600">—</span>
                        <span className="text-[14px] font-medium text-slate-300">
                          Local Document Studio
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[9.5px] font-medium text-emerald-300">
                          <ShieldCheck size={9} /> Fully Offline
                        </span>
                      </div>
                      <p className="mt-1.5 max-w-[560px] text-[11.5px] leading-relaxed text-slate-500">
                        Open any folder on this machine. PocketDB creates a local NDJSON workspace
                        and seeds it instantly — no server, no account, no network.
                      </p>
                    </div>
                  </div>

                  <div className="hidden items-center gap-3 rounded-xl border border-ink-700/70 bg-ink-950/45 px-3.5 py-2.5 xl:flex">
                    <div className="flex items-center gap-2">
                      <HardDrive size={13} className="text-brand-400/80" />
                      <div>
                        <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-600">
                          Storage
                        </p>
                        <p className="mt-0.5 text-[10.5px] font-medium text-slate-300">NDJSON on disk</p>
                      </div>
                    </div>
                    <span className="h-7 w-px bg-ink-700" />
                    <div className="flex items-center gap-2">
                      <WifiOff size={13} className="text-emerald-400/80" />
                      <div>
                        <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-600">
                          Network
                        </p>
                        <p className="mt-0.5 text-[10.5px] font-medium text-slate-300">Never required</p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-5">
                  <div className="mb-1.5 flex items-center justify-between gap-3">
                    <label
                      htmlFor="launchpad-data-dir"
                      className="font-mono text-[9px] uppercase tracking-[0.16em] text-slate-500"
                    >
                      Data directory
                    </label>
                    <span className="hidden font-mono text-[9px] text-slate-700 sm:inline">
                      local · ndjson · aes-256 ready
                    </span>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-600 bg-ink-950/80 px-3 transition-colors focus-within:border-brand-500/70 focus-within:ring-2 focus-within:ring-brand-500/10">
                      <HardDrive size={13} className="shrink-0 text-slate-600" />
                      <input
                        id="launchpad-data-dir"
                        ref={quickRef}
                        value={quickUri}
                        onChange={(e) => setQuickUri(e.target.value)}
                        onKeyDown={(e) =>
                          e.key === 'Enter' &&
                          quickUri.trim() &&
                          connect({
                            name: 'Quick connect',
                            color: null,
                            favorite: false,
                            uri: quickUri.trim(),
                          })
                        }
                        placeholder={EXAMPLE_URI}
                        spellCheck={false}
                        autoComplete="off"
                        className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-slate-200 outline-none placeholder:text-slate-700"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => browse((picked) => setQuickUri(pathToPocketUri(picked)))}
                      title="Pick a data folder"
                      aria-label="Pick a data folder"
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-ink-600 bg-ink-900/70 px-3 text-slate-400 transition-colors hover:border-ink-500 hover:bg-ink-850 hover:text-slate-200"
                    >
                      <FolderOpen size={15} />
                    </button>
                    <Button
                      variant="primary"
                      disabled={busy || !quickUri.trim()}
                      onClick={() =>
                        connect({
                          name: 'Quick connect',
                          color: null,
                          favorite: false,
                          uri: quickUri.trim(),
                        })
                      }
                      className="h-10 shrink-0 justify-center px-5 text-[12.5px] font-semibold shadow-[0_0_28px_-10px_rgba(20,184,166,0.75)]"
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : null}
                      {busy ? 'Connecting…' : 'Connect'}
                    </Button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[10.5px] leading-relaxed text-slate-600">
                      New folders are created and seeded automatically. Existing data opens in place.
                    </p>
                    <button
                      type="button"
                      onClick={connectDefault}
                      disabled={busy || !initialUri}
                      title={initialUri ? initialUri : 'The default directory is not available yet'}
                      className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-brand-300/90 transition-colors hover:text-brand-200 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      Use default directory <ArrowRight size={11} />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* saved connections */}
            <section className="mt-8">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[13px] font-semibold text-slate-200">Saved connections</h2>
                    <span className="rounded-full border border-ink-700 bg-ink-900 px-2 py-0.5 font-mono text-[9px] text-slate-500">
                      {saved.length}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-600">
                    Local directories you can reopen instantly.
                  </p>
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  <div className="relative">
                    <Search
                      size={12}
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-600"
                    />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search connections…"
                      aria-label="Search saved connections"
                      spellCheck={false}
                      className="h-9 w-40 rounded-lg border border-ink-700 bg-ink-900/70 pl-8 pr-2.5 text-[11px] text-slate-200 outline-none placeholder:text-slate-700 focus:border-brand-500/60 sm:w-52"
                    />
                  </div>
                  <Button variant="subtle" className="h-9 shrink-0 px-3 text-[11.5px]" onClick={openNew}>
                    <Plus size={12} /> New connection
                  </Button>
                </div>
              </div>

              {filtered.length > 0 ? (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filtered.map((connection) => (
                    <ConnectionCard
                      key={connection.id}
                      connection={connection}
                      busy={busy}
                      onConnect={connect}
                      onEdit={openEdit}
                      onDelete={forget}
                    />
                  ))}
                </div>
              ) : (
                <div className="mt-3 flex flex-col items-center justify-center rounded-xl border border-dashed border-ink-700 bg-ink-900/30 px-6 py-9 text-center">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-ink-700 bg-ink-900 text-slate-600">
                    <Database size={15} />
                  </span>
                  <p className="mt-3 text-[12px] font-medium text-slate-400">
                    {saved.length === 0 ? 'No saved connections yet' : 'No connections match your search'}
                  </p>
                  <p className="mt-1 max-w-sm text-[10.5px] leading-relaxed text-slate-600">
                    {saved.length === 0
                      ? 'Quick-connect above, or add a data directory to keep it one click away.'
                      : 'Try a different name or path.'}
                  </p>
                  {saved.length === 0 && (
                    <Button variant="ghost" className="mt-3 text-[11px]" onClick={openNew}>
                      <Plus size={12} /> Add connection
                    </Button>
                  )}
                </div>
              )}
            </section>

            {/* Web Studio feature banner */}
            <section className="relative mt-8 overflow-hidden rounded-2xl border border-ink-700 bg-[linear-gradient(115deg,#101923_0%,#0e151e_55%,#0d1519_100%)]">
              <div
                className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-brand-500/[0.075] blur-3xl"
                aria-hidden
              />
              <div className="relative flex flex-col gap-5 p-5 lg:flex-row lg:items-center lg:justify-between lg:p-6">
                <div className="flex min-w-0 items-start gap-4">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand-500/20 bg-brand-500/10 text-brand-300">
                    <Code2 size={19} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-brand-300/80">
                        Web Studio
                      </p>
                      <span className="inline-flex items-center gap-1 rounded-full border border-ink-700 bg-ink-950/60 px-2 py-0.5 font-mono text-[8.5px] text-slate-500">
                        offline react studio
                      </span>
                    </div>
                    <h2 className="mt-1 text-[15px] font-semibold text-slate-100">
                      Build React apps without leaving your machine.
                    </h2>
                    <p className="mt-1 max-w-[560px] text-[11px] leading-relaxed text-slate-500">
                      Edit JSX, TSX and CSS in Monaco, bundle with esbuild, then preview in a
                      sandboxed iframe. Import an existing React folder or start from a template.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {[
                        { icon: Code2, label: 'Monaco editor' },
                        { icon: Sparkles, label: 'esbuild bundling' },
                        { icon: ShieldCheck, label: 'Sandboxed preview' },
                      ].map(({ icon: Icon, label }) => (
                        <span
                          key={label}
                          className="inline-flex items-center gap-1 rounded-md border border-ink-700/80 bg-ink-950/45 px-2 py-1 text-[9.5px] text-slate-500"
                        >
                          <Icon size={10} className="text-brand-400/70" /> {label}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 flex-col items-start gap-2.5 lg:items-end">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-ink-700 bg-ink-950/60 px-2.5 py-1 font-mono text-[9.5px] text-slate-500">
                    <span className="text-slate-600">shortcut</span>
                    <Kbd>Alt</Kbd>
                    <Kbd>8</Kbd>
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="primary"
                      disabled={busy || !(quickUri || initialUri)}
                      onClick={() => openWebStudio(quickUri || initialUri || '')}
                      className="h-9 px-4 text-[12px] font-semibold"
                    >
                      {busy ? <Loader2 size={13} className="animate-spin" /> : <Code2 size={13} />}
                      Open Web Studio
                    </Button>
                    <button
                      type="button"
                      onClick={() => browse((picked) => setQuickUri(pathToPocketUri(picked)))}
                      title="Pick a data folder for Web Studio"
                      aria-label="Pick a data folder for Web Studio"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-ink-600 bg-ink-900/70 text-slate-400 transition-colors hover:border-ink-500 hover:bg-ink-850 hover:text-slate-200"
                    >
                      <FolderOpen size={14} />
                    </button>
                  </div>
                  <p className="text-[9.5px] text-slate-600">
                    Projects stay in your PocketDB data directory.
                  </p>
                </div>
              </div>
            </section>

            <div className="flex items-center justify-between gap-3 pb-1 pt-7 font-mono text-[9px] text-slate-700">
              <span className="flex items-center gap-1.5">
                <ShieldCheck size={10} /> local-first
                <span className="text-slate-800">/</span>
                zero network
              </span>
              <span>PocketDB Studio v{appVersion || '1.3.0'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ------------------------- local palette ------------------------ */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={commandItems}
      />

      {/* ------------------------- settings modal ----------------------- */}
      {settingsOpen && (
        <Modal
          title="Workspace settings"
          subtitle="Local-first defaults, storage and shortcuts"
          width="max-w-xl"
          onClose={() => setSettingsOpen(false)}
          footer={
            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>
              Close
            </Button>
          }
        >
          {settingsError && (
            <div className="mb-3">
              <Banner onClose={() => setSettingsError(null)}>{settingsError}</Banner>
            </div>
          )}

          <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[9.5px] uppercase tracking-[0.15em] text-slate-500">
                  Default data directory
                </p>
                <p className="mt-1.5 break-all font-mono text-[11px] leading-relaxed text-slate-400">
                  {initialUri || quickUri || 'Not available yet'}
                </p>
              </div>
              <Button variant="subtle" className="shrink-0 text-[11px]" onClick={openDirectory}>
                <FolderOpen size={12} /> Open folder
              </Button>
            </div>
            <button
              type="button"
              onClick={useSettingsDirectory}
              disabled={!initialUri}
              className="mt-3 inline-flex items-center gap-1 text-[10.5px] font-medium text-brand-300 hover:text-brand-200 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Use this directory <ArrowRight size={11} />
            </button>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {[
              ['Storage', 'NDJSON files'],
              ['Encryption', 'AES-256-GCM'],
              ['Network', 'Never required'],
              ['Version', `v${appVersion || '1.3.0'}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-ink-700/70 bg-ink-950/45 px-3 py-2">
                <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-slate-600">
                  {label}
                </p>
                <p className="mt-1 text-[11px] font-medium text-slate-300">{value}</p>
              </div>
            ))}
          </div>

          <div className="mt-3 rounded-lg border border-ink-700 bg-ink-900/60 px-4 py-2.5">
            <div className="flex items-center gap-1.5 pb-1">
              <Sparkles size={11} className="text-brand-400" />
              <p className="font-mono text-[9.5px] uppercase tracking-[0.15em] text-slate-500">
                Shortcuts
              </p>
            </div>
            <ShortcutRow keys={[MOD_KEY, 'K']} label="Search connections & commands" />
            <ShortcutRow keys={['Alt', '8']} label="Open Web Studio" />
            <ShortcutRow keys={['↵']} label="Connect from the data directory field" />
          </div>

          <p className="mt-3 flex items-start gap-2 text-[10px] leading-relaxed text-slate-600">
            <Check size={11} className="mt-0.5 shrink-0 text-emerald-500/80" />
            PocketDB runs entirely on this machine. Connections point at ordinary folders, so
            you can back them up, move them, or open them with any text editor.
          </p>
        </Modal>
      )}

      {/* ------------------------ form sheet ------------------------ */}
      {sheetOpen && (
        <Modal
          title={editingId ? 'Edit connection' : 'New connection'}
          subtitle="Connections are local data directories"
          onClose={() => setSheetOpen(false)}
          width="max-w-2xl"
          footer={
            <>
              <Button variant="ghost" onClick={() => setSheetOpen(false)}>Cancel</Button>
              <Button variant="subtle" onClick={saveOnly} disabled={busy}>Save</Button>
              <Button
                variant="subtle"
                onClick={() => connect(buildConnection())}
                disabled={busy}
              >
                Connect
              </Button>
              <Button
                variant="primary"
                onClick={() => connect(buildConnection(), { save: true })}
                disabled={busy}
              >
                {busy ? 'Connecting…' : 'Save & Connect'}
              </Button>
            </>
          }
        >
          {error && (
            <div className="mb-3">
              <Banner onClose={() => setError(null)}>{error}</Banner>
            </div>
          )}

          {/* URI / directory */}
          <div className="flex items-center justify-between">
            <label className="text-sm font-semibold text-slate-200">URI</label>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">Edit connection string</span>
              <Switch on={editUri} onToggle={() => setEditUri((v) => !v)} />
            </div>
          </div>

          {editUri ? (
            <textarea
              value={uri}
              onChange={(e) => setUri(e.target.value)}
              spellCheck={false}
              className="mt-2 h-20 w-full resize-y rounded-md border border-ink-600 bg-ink-900 p-3 font-mono text-sm text-slate-100 outline-none focus:border-brand-500"
            />
          ) : (
            <div className="mt-2 flex gap-2">
              <input
                value={dir}
                onChange={(e) => { setDir(e.target.value); setUri(pathToPocketUri(e.target.value)); }}
                spellCheck={false}
                className="min-w-0 flex-1 rounded-md border border-ink-600 bg-ink-900 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-brand-500"
              />
              <Button variant="subtle" onClick={() => browse((picked) => { setDir(picked); setUri(pathToPocketUri(picked)); })}>
                <FolderOpen size={14} /> Browse
              </Button>
            </div>
          )}

          {/* name + color */}
          <div className="mt-4 grid grid-cols-2 gap-4">
            <div>
              <label className="text-sm font-semibold text-slate-200">Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Local data directory"
                className="mt-1.5 w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
              />
            </div>
            <div>
              <label className="text-sm font-semibold text-slate-200">Color</label>
              <div className="mt-1.5">
                <ColorSelect value={color} onChange={setColor} />
              </div>
            </div>
          </div>

          {/* favorite */}
          <div className="mt-4 flex items-center justify-between rounded-md border border-ink-700 bg-ink-900 px-3 py-2.5">
            <div>
              <p className="text-sm font-semibold text-slate-200">Favorite this connection</p>
              <p className="mt-0.5 text-xs text-slate-600">Auto-connects on launch and pins to the top</p>
            </div>
            <Switch on={favorite} onToggle={() => setFavorite((v) => !v)} />
          </div>

          {/* advanced */}
          <button
            onClick={() => setShowAdvanced((v) => !v)}
            className="mt-4 text-xs font-semibold text-slate-400 hover:text-slate-200"
          >
            {showAdvanced ? '▾' : '▸'} Advanced options
          </button>
          {showAdvanced && (
            <div className="mt-2 space-y-3 rounded-md border border-ink-700 bg-ink-900 p-3 text-xs text-slate-500">
              <div>
                <p>
                  Each database is a folder and each collection an{' '}
                  <span className="text-slate-300">NDJSON</span> file inside it. Connecting to a path
                  that does not exist yet creates it and seeds demo data.
                </p>
                <p className="mt-2 break-all font-mono text-[11px] text-brand-300">{uri || EXAMPLE_URI}</p>
              </div>
              <div>
                <label className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  encryption passphrase (optional)
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="leave empty unless this data directory is encrypted"
                  autoComplete="off"
                  className="w-full rounded border border-ink-600 bg-ink-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-brand-500"
                />
                <p className="mt-1.5">
                  If the data directory was connected with a passphrase before, provide the same
                  one — every file on disk is AES-256-GCM encrypted and needs it to decrypt.
                </p>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
