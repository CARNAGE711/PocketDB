/**
 * useWebStudio — the complete state and side-effect layer behind Web Studio.
 *
 * Responsibilities:
 *  - project + virtual-file persistence through the PocketDB renderer API
 *  - the offline build lifecycle (save dirty files → web.build.run → preview)
 *  - console capture and the sandboxed `window.pocketdb` postMessage bridge
 *  - data binding (collection + write gate) and read-only DB preview rows
 *  - editor/tab/drawer UI state and keyboard shortcuts
 *
 * UI components receive this object and stay free of persistence details.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { baseName, isVisibleProjectPath, normalizeProjectPath, typeOf } from './helpers.js';

export const idleBuild = {
  status: 'idle',
  steps: [],
  errors: [],
  durationMs: null,
  details: null,
};

const MAX_CONSOLE_ROWS = 500;

export default function useWebStudio({ db, dataDir = '', onClose }) {
  /* ----------------------------- workspace -------------------------- */
  const [version, setVersion] = useState('');
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [collections, setCollections] = useState([]);

  /* ------------------------------- files ---------------------------- */
  const [files, setFiles] = useState({});
  const [saved, setSaved] = useState({});
  const [binaryPaths, setBinaryPaths] = useState(() => new Set());
  const [openPaths, setOpenPaths] = useState([]);
  const [activePath, setActivePath] = useState(null);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });

  /* ------------------------------- build ---------------------------- */
  const [build, setBuild] = useState(idleBuild);
  const [problems, setProblems] = useState([]);
  const [history, setHistory] = useState([]);
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [isBuilding, setIsBuilding] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(null);

  /* ----------------------------- app data --------------------------- */
  const [dbRows, setDbRows] = useState([]);
  const [dbTotal, setDbTotal] = useState(0);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbError, setDbError] = useState(null);

  /* ------------------------------- chrome --------------------------- */
  const [viewMode, setViewMode] = useState('split'); // split | code | preview
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState('console'); // console | problems | log | data | terminal
  const [drawerHeight, setDrawerHeight] = useState(168);
  const [previewPct, setPreviewPct] = useState(44);
  const [device, setDevice] = useState('desktop');
  const [autoRun, setAutoRun] = useState(true);
  const [minimap, setMinimap] = useState(false);
  const [palette, setPalette] = useState(null); // commands | files
  const [dialog, setDialog] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [toast, setToast] = useState(null);

  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const revealRef = useRef(null);

  const editorRef = useRef(null);
  const iframeRef = useRef(null);
  const previewUrlRef = useRef(null);
  const buildTokenRef = useRef(0);
  const toastTimerRef = useRef(null);

  const projectRef = useRef(null);
  const filesRef = useRef({});
  const savedRef = useRef({});
  const activeProjectIdRef = useRef(null);
  const activePathRef = useRef(null);
  const autoRunRef = useRef(autoRun);

  projectRef.current = project;
  filesRef.current = files;
  savedRef.current = saved;
  activeProjectIdRef.current = activeProjectId;
  activePathRef.current = activePath;
  autoRunRef.current = autoRun;

  /* ------------------------------ toasts --------------------------- */
  const showToast = useCallback((text, kind = 'ok') => {
    setToast({ text, kind });
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

  useEffect(() => {
    api.appVersion().then(setVersion).catch(() => {});
  }, []);

  /* ---------------------------- preview URL ------------------------ */
  const clearPreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    []
  );

  /* ---------------------------- project I/O ------------------------ */
  const applyProject = useCallback((proj, resetTabs = false, { preserveDirty = false } = {}) => {
    const diskMap = Object.fromEntries((proj.files || []).map((file) => [file.path, file.content]));
    const map = { ...diskMap };
    if (preserveDirty) {
      for (const path of Object.keys(map)) {
        if (filesRef.current[path] !== undefined && filesRef.current[path] !== savedRef.current[path]) {
          map[path] = filesRef.current[path];
        }
      }
    }
    setProject(proj);
    setFiles(map);
    setSaved(diskMap);
    setBinaryPaths(
      new Set((proj.files || []).filter((file) => file.binary).map((file) => file.path))
    );

    const visible = (proj.files || []).filter((file) => isVisibleProjectPath(file.path));
    const preferred = proj.entryPoint && map[proj.entryPoint] !== undefined
      ? proj.entryPoint
      : visible[0]?.path;

    if (resetTabs) {
      setOpenPaths(preferred ? [preferred] : []);
      setActivePath(preferred || null);
      setProblems([]);
      setBuild(idleBuild);
    } else {
      setOpenPaths((prev) => {
        const kept = prev.filter((path) => map[path] !== undefined);
        return kept.length ? kept : preferred ? [preferred] : [];
      });
      setActivePath((prev) => (prev && map[prev] !== undefined ? prev : preferred || null));
    }
  }, []);

  const loadCollections = useCallback(async () => {
    try {
      setCollections(await api.listCollections(db));
    } catch {
      setCollections([]);
    }
  }, [db]);

  const saveAllDirty = useCallback(
    async (projectId) => {
      if (!projectId) return;
      const currentFiles = filesRef.current;
      const currentSaved = savedRef.current;
      const dirty = Object.keys(currentFiles).filter((path) => currentFiles[path] !== currentSaved[path]);
      for (const path of dirty) {
        await api.webFileWrite(db, projectId, path, currentFiles[path], typeOf(path));
      }
      if (dirty.length) {
        setSaved((prev) => {
          const next = { ...prev };
          dirty.forEach((path) => {
            next[path] = currentFiles[path];
          });
          return next;
        });
      }
    },
    [db]
  );

  const runBuild = useCallback(
    async ({ projectId = activeProjectIdRef.current, silent = false } = {}) => {
      if (!projectId) return;
      const token = ++buildTokenRef.current;
      setIsBuilding(true);
      setBuild({ status: 'running', steps: [], errors: [], durationMs: null, details: null });
      try {
        if (projectId === activeProjectIdRef.current) await saveAllDirty(projectId);
        const res = await api.webBuildRun(db, projectId);
        if (buildTokenRef.current !== token) return;

        if (res.ok) {
          const blob = new Blob([res.html], { type: 'text/html' });
          const url = URL.createObjectURL(blob);
          if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
          previewUrlRef.current = url;
          setPreviewUrl(url);
          setProblems([]);
          setConsoleLogs([]);
          setBuild({
            status: 'ok',
            steps: res.steps || [],
            errors: [],
            durationMs: res.durationMs,
            details: res.details || null,
          });
          if (!silent) showToast(`Build succeeded in ${Math.round(res.durationMs)}ms`);
        } else {
          const errors = res.errors || [];
          setProblems(errors);
          setBuild({
            status: 'error',
            steps: res.steps || [],
            errors,
            durationMs: res.durationMs,
            details: null,
          });
          setDrawerOpen(true);
          setDrawerTab('problems');
          showToast(res.message || 'Build failed', 'error');
        }
        const logs = await api.webBuildLogs(db, projectId, 60).catch(() => []);
        if (buildTokenRef.current === token) setHistory(logs);
      } catch (err) {
        if (buildTokenRef.current !== token) return;
        setBuild({
          status: 'error',
          steps: [],
          errors: [{ stage: 'error', text: err.message }],
          durationMs: null,
          details: null,
        });
        setProblems([{ stage: 'error', text: err.message }]);
        setDrawerOpen(true);
        setDrawerTab('problems');
        showToast(err.message, 'error');
      } finally {
        if (buildTokenRef.current === token) setIsBuilding(false);
      }
    },
    [db, saveAllDirty, showToast]
  );

  const openProject = useCallback(
    async (id, { build: autoBuild = true, silent = true } = {}) => {
      if (!id) return;
      try {
        const proj = await api.webProjectsGet(db, id);
        if (!proj) return;
        clearPreview();
        setConsoleLogs([]);
        setDbRows([]);
        setDbTotal(0);
        setDbError(null);
        applyProject(proj, true);
        setActiveProjectId(id);
        loadCollections();
        const logs = await api.webBuildLogs(db, id, 60).catch(() => []);
        setHistory(logs);
        if (autoBuild) await runBuild({ projectId: id, silent });
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
    [db, applyProject, clearPreview, runBuild, showToast, loadCollections]
  );

  const resetWorkspace = useCallback(() => {
    clearPreview();
    setActiveProjectId(null);
    setProject(null);
    setFiles({});
    setSaved({});
    setBinaryPaths(new Set());
    setOpenPaths([]);
    setActivePath(null);
    setProblems([]);
    setBuild(idleBuild);
    setHistory([]);
    setConsoleLogs([]);
    setDbRows([]);
    setDbTotal(0);
  }, [clearPreview]);

  const loadProjects = useCallback(
    async ({ autoOpen = false } = {}) => {
      try {
        const list = await api.webProjectsList(db);
        setProjects(list);
        if (list.length > 0) {
          if (autoOpen) await openProject(list[0].id, { silent: true });
        } else {
          resetWorkspace();
        }
        return list;
      } catch (err) {
        showToast(err.message, 'error');
        return [];
      }
    },
    [db, openProject, resetWorkspace, showToast]
  );

  useEffect(() => {
    if (db) loadProjects({ autoOpen: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const refreshProject = useCallback(async () => {
    if (!activeProjectIdRef.current) return;
    try {
      const proj = await api.webProjectsGet(db, activeProjectIdRef.current);
      if (proj) applyProject(proj, false, { preserveDirty: true });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, applyProject, showToast]);

  /* ------------------------------ files ---------------------------- */
  const dirtyPaths = useMemo(
    () => new Set(Object.keys(files).filter((path) => files[path] !== saved[path])),
    [files, saved]
  );
  const unsavedCount = dirtyPaths.size;

  const openFile = useCallback((path, line = null) => {
    if (!path) return;
    setOpenPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActivePath(path);
    if (line) {
      revealRef.current = { path, line, column: 1 };
      setEditorReadyTick((tick) => tick + 1);
    }
  }, []);

  const forceCloseFile = useCallback((path) => {
    setOpenPaths((prev) => {
      const index = prev.indexOf(path);
      const next = prev.filter((item) => item !== path);
      if (path === activePathRef.current) {
        const fallback = next[Math.max(0, index - 1)] || next[0] || null;
        setActivePath(fallback);
      }
      return next;
    });
  }, []);

  const closeFile = useCallback(
    (path) => {
      if (path && filesRef.current[path] !== savedRef.current[path]) {
        setConfirmState({ kind: 'close-dirty-file', path });
        return;
      }
      forceCloseFile(path);
    },
    [forceCloseFile]
  );

  const updateFile = useCallback((path, value) => {
    setFiles((prev) => ({ ...prev, [path]: value }));
  }, []);

  const saveFile = useCallback(
    async (path = activePathRef.current, { notify = true } = {}) => {
      if (!path || !activeProjectIdRef.current) return true;
      try {
        await api.webFileWrite(db, activeProjectIdRef.current, path, filesRef.current[path] ?? '', typeOf(path));
        setSaved((prev) => ({ ...prev, [path]: filesRef.current[path] ?? '' }));
        if (notify) showToast(`Saved ${baseName(path)}`);
        return true;
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      }
    },
    [db, showToast]
  );

  const saveAll = useCallback(async () => {
    if (!activeProjectIdRef.current) return true;
    try {
      await saveAllDirty(activeProjectIdRef.current);
      showToast('All changes saved');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  }, [saveAllDirty, showToast]);

  /** Ctrl+S: persist, then rebuild automatically when Auto-run is on. */
  const saveActive = useCallback(async () => {
    const ok = await saveFile(activePathRef.current, { notify: false });
    if (!ok) return false;
    showToast('Saved');
    if (autoRunRef.current && activeProjectIdRef.current) await runBuild({ silent: true });
    return true;
  }, [saveFile, runBuild, showToast]);

  const requestClose = useCallback(() => {
    const count = Object.keys(filesRef.current).filter(
      (path) => filesRef.current[path] !== savedRef.current[path]
    ).length;
    if (count > 0) setDialog({ kind: 'close-studio', count });
    else onClose();
  }, [onClose]);

  const createFile = useCallback(
    async (pathInput) => {
      if (!activeProjectIdRef.current) return;
      const path = normalizeProjectPath(pathInput);
      if (!path) throw new Error('Enter a file path.');
      if (filesRef.current[path] !== undefined) throw new Error(`"${path}" already exists.`);
      await api.webFileWrite(db, activeProjectIdRef.current, path, '', typeOf(path));
      await refreshProject();
      openFile(path);
      showToast(`Created ${path}`);
    },
    [db, refreshProject, openFile, showToast]
  );

  const createFolder = useCallback(
    async (folderInput) => {
      if (!activeProjectIdRef.current) return;
      const folder = normalizeProjectPath(folderInput);
      if (!folder) throw new Error('Enter a folder name.');
      const prefix = `${folder}/`;
      if (Object.keys(filesRef.current).some((path) => path.startsWith(prefix))) {
        throw new Error(`"${folder}" already exists.`);
      }
      // .keep is a hidden marker so the empty folder survives in the tree.
      await api.webFileWrite(db, activeProjectIdRef.current, `${folder}/.keep`, '', 'text');
      await refreshProject();
      showToast(`Created ${folder}/`);
    },
    [db, refreshProject, showToast]
  );

  const renameFile = useCallback(
    async (oldPath, newPathInput) => {
      if (!activeProjectIdRef.current) return;
      const newPath = normalizeProjectPath(newPathInput);
      if (!newPath) throw new Error('Enter a file path.');
      if (oldPath === newPath) return;
      if (filesRef.current[newPath] !== undefined) throw new Error(`"${newPath}" already exists.`);
      // Persist unsaved edits first so the rename moves the content the user sees.
      await saveAllDirty(activeProjectIdRef.current);
      await api.webFileRename(db, activeProjectIdRef.current, oldPath, newPath);
      setOpenPaths((prev) => prev.map((path) => (path === oldPath ? newPath : path)));
      setActivePath((prev) => (prev === oldPath ? newPath : prev));
      await refreshProject();
      showToast(`Renamed to ${newPath}`);
    },
    [db, refreshProject, saveAllDirty, showToast]
  );

  const deleteFile = useCallback(
    async (path) => {
      if (!activeProjectIdRef.current) return;
      await api.webFileDelete(db, activeProjectIdRef.current, path);
      setOpenPaths((prev) => prev.filter((item) => item !== path));
      setActivePath((prev) => (prev === path ? null : prev));
      await refreshProject();
      showToast(`Deleted ${path}`);
    },
    [db, refreshProject, showToast]
  );

  /* ---------------------------- project ops ------------------------ */
  const createProject = useCallback(
    async (values) => {
      const created = await api.webProjectsCreate(db, {
        name: values.name,
        description: values.description,
        template: values.template,
        entryPoint: values.entryPoint,
        dataCollection: 'sample-data',
        allowWrites: false,
      });
      setProjects((prev) => [created, ...prev]);
      setDialog(null);
      await openProject(created.id, { build: true, silent: true });
      showToast(`Created "${created.name}"`);
    },
    [db, openProject, showToast]
  );

  const updateProjectMeta = useCallback(
    async (patch, { silent = true } = {}) => {
      if (!activeProjectIdRef.current) return;
      const updated = await api.webProjectsUpdate(db, activeProjectIdRef.current, patch);
      setProject((prev) => (prev ? { ...prev, ...updated } : prev));
      setProjects((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      if (!silent) showToast('Project settings saved');
    },
    [db, showToast]
  );

  const duplicateProject = useCallback(
    async (source, name) => {
      const duplicate = await api.webProjectsDuplicate(db, source.id, name);
      setDialog(null);
      await loadProjects();
      await openProject(duplicate.id, { silent: true });
      showToast(`Duplicated as "${duplicate.name}"`);
    },
    [db, loadProjects, openProject, showToast]
  );

  const deleteProject = useCallback(
    async (target) => {
      await api.webProjectsDelete(db, target.id);
      setConfirmState(null);
      clearPreview();
      const list = await api.webProjectsList(db);
      setProjects(list);
      if (activeProjectIdRef.current === target.id) {
        resetWorkspace();
        if (list[0]) await openProject(list[0].id, { silent: true });
      }
      showToast(`Deleted "${target.name}"`);
    },
    [db, clearPreview, resetWorkspace, openProject, showToast]
  );

  const exportProject = useCallback(
    async (target = projectRef.current) => {
      if (!target) return;
      try {
        const res = await api.webProjectExportFile(db, target.id);
        if (!res.canceled) showToast(`Exported to ${res.path}`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
    [db, showToast]
  );

  const importProject = useCallback(async () => {
    try {
      const res = await api.webProjectImportFile(db);
      if (res.canceled) return;
      await loadProjects();
      await openProject(res.project.id, { silent: true });
      showToast(`Imported "${res.project.name}"`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, loadProjects, openProject, showToast]);

  /** Open an existing React project from disk (native folder picker). */
  const importProjectFolder = useCallback(async () => {
    try {
      const res = await api.webProjectImportFolder(db);
      if (res.canceled) return;
      await loadProjects();
      await openProject(res.project.id, { silent: true });
      const count = res.stats?.files ?? res.project.files?.length ?? 0;
      const warning = res.warnings && res.warnings.length ? ` · ${res.warnings[0]}` : '';
      showToast(`Opened React folder "${res.project.name}" — ${count} file(s)${warning}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [db, loadProjects, openProject, showToast]);

  /* ---------------------------- data binding ----------------------- */
  const updateBinding = useCallback(
    async (patch) => {
      try {
        await updateProjectMeta(patch);
        if (patch.dataCollection) {
          setDbRows([]);
          if (autoRunRef.current && activeProjectIdRef.current) {
            await runBuild({ silent: true });
          }
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
    [updateProjectMeta, runBuild, showToast]
  );

  const loadDbRows = useCallback(async () => {
    const binding = projectRef.current?.dataCollection || 'sample-data';
    setDbLoading(true);
    setDbError(null);
    try {
      const result = await api.find(db, binding, { filter: {}, skip: 0, limit: 120 });
      setDbRows(result.documents || []);
      setDbTotal(result.total ?? 0);
    } catch (err) {
      setDbRows([]);
      setDbTotal(0);
      setDbError(err.message);
    } finally {
      setDbLoading(false);
    }
  }, [db]);

  useEffect(() => {
    if (drawerTab === 'data' && project?.dataCollection) loadDbRows();
  }, [drawerTab, project?.dataCollection, build.status, loadDbRows]);

  /* ---------------------------- data bridge ------------------------ */
  useEffect(() => {
    const onMessage = async (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;

      if (data.source === 'pocketdb-preview') {
        setConsoleLogs((prev) => [
          ...prev.slice(-(MAX_CONSOLE_ROWS - 1)),
          { level: data.level || 'log', text: String(data.text ?? ''), ts: Date.now() },
        ]);
        return;
      }
      if (data.source !== 'pocketdb-sdk') return;

      const reply = (payload) => {
        try {
          event.source.postMessage({ source: 'pocketdb-sdk-response', id: data.id, ...payload }, '*');
        } catch {
          /* preview detached */
        }
      };

      try {
        const collection = data.collection || projectRef.current?.dataCollection || 'sample-data';
        let result;
        if (data.method === 'find') {
          result = await api.find(db, collection, {
            filter: data.filter || {},
            skip: data.skip || 0,
            limit: Math.min(Number(data.limit) || 200, 1000),
          });
        } else if (data.method === 'count') {
          const found = await api.find(db, collection, { filter: data.filter || {}, skip: 0, limit: 1 });
          result = found.total;
        } else if (data.method === 'collections') {
          result = await api.listCollections(db);
        } else if (data.method === 'insert') {
          if (!projectRef.current?.allowWrites) {
            throw new Error('Writes are disabled for this project. Enable them in the data binding menu.');
          }
          result = await api.insertOne(db, collection, data.doc || {});
        } else {
          throw new Error(`Unknown PocketDB method "${data.method}".`);
        }
        reply({ ok: true, data: result });
      } catch (err) {
        reply({ ok: false, error: err.message });
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [db]);

  /* --------------------------- cursor reveal ----------------------- */
  useEffect(() => {
    const reveal = revealRef.current;
    if (!reveal || !editorRef.current || reveal.path !== activePath) return;
    const position = { lineNumber: reveal.line || 1, column: reveal.column || 1 };
    editorRef.current.revealPositionInCenter(position);
    editorRef.current.setPosition(position);
    editorRef.current.focus();
    revealRef.current = null;
  }, [activePath, editorReadyTick]);

  /* ---------------------------- automation ------------------------- */
  const toggleAutoRun = useCallback(() => {
    const next = !autoRunRef.current;
    autoRunRef.current = next;
    setAutoRun(next);
    if (next && activeProjectIdRef.current) runBuild({ silent: true });
  }, [runBuild]);

  /* ---------------------------- shortcuts -------------------------- */
  const actionRef = useRef({});
  actionRef.current = {
    saveActive,
    saveAll,
    runBuild,
    openFile,
    closeFile,
    setDrawerOpen,
    setExplorerOpen,
    setPalette,
    activePath,
    palette,
    dialog,
    confirmState,
  };

  useEffect(() => {
    const onKey = (event) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      const stop = () => {
        event.preventDefault();
        event.stopPropagation();
      };

      if (actionRef.current.palette) {
        if (key === 'k' || (key === 'p' && event.shiftKey)) {
          stop();
          actionRef.current.setPalette(null);
        }
        return;
      }
      if (actionRef.current.dialog || actionRef.current.confirmState) return;

      if (key === 's' && !event.shiftKey) {
        stop();
        actionRef.current.saveActive();
      } else if (key === 's' && event.shiftKey) {
        stop();
        actionRef.current.saveAll();
      } else if (key === 'enter') {
        stop();
        actionRef.current.runBuild();
      } else if (key === 'k') {
        // Capture + stop so the app-level Ctrl+K palette stays out of the way.
        stop();
        actionRef.current.setPalette((current) => (current ? null : 'commands'));
      } else if (key === 'p' && event.shiftKey) {
        stop();
        actionRef.current.setPalette('commands');
      } else if (key === 'p') {
        stop();
        actionRef.current.setPalette('files');
      } else if (key === '`') {
        stop();
        actionRef.current.setDrawerOpen((value) => !value);
      } else if (key === 'b' && !event.shiftKey) {
        stop();
        actionRef.current.setExplorerOpen((value) => !value);
      } else if (key === 'w' && !event.shiftKey) {
        if (actionRef.current.activePath) {
          stop();
          actionRef.current.closeFile(actionRef.current.activePath);
        }
      }
    };

    // Capture phase keeps studio shortcuts ahead of the app-level palette.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return {
    /* identity */
    db,
    dataDir,
    version,

    /* workspace */
    projects,
    project,
    activeProjectId,
    collections,

    /* editor */
    files,
    saved,
    binaryPaths,
    openPaths,
    activePath,
    dirtyPaths,
    unsavedCount,
    cursor,
    minimap,
    editorContent: activePath ? files[activePath] ?? '' : '',

    /* build + preview */
    build,
    problems,
    history,
    consoleLogs,
    isBuilding,
    previewUrl,
    device,
    autoRun,
    drawerOpen,
    drawerTab,
    drawerHeight,
    dbRows,
    dbTotal,
    dbLoading,
    dbError,

    /* chrome */
    viewMode,
    explorerOpen,
    previewPct,
    palette,
    dialog,
    confirmState,
    toast,

    /* refs */
    editorRef,
    iframeRef,

    /* actions */
    setViewMode,
    setExplorerOpen,
    setDrawerOpen,
    setDrawerTab,
    setDrawerHeight,
    setPreviewPct,
    setDevice,
    setMinimap,
    clearConsole: () => setConsoleLogs([]),
    setPalette,
    setDialog,
    setConfirmState,
    setToast,
    toggleAutoRun,
    showToast,
    onEditorMount: (editor) => {
      editorRef.current = editor;
      editor.onDidChangeCursorPosition((event) => {
        setCursor({ line: event.position.lineNumber, column: event.position.column });
      });
      editor.focus();
    },
    openFile,
    closeFile,
    forceCloseFile,
    updateFile,
    saveFile,
    saveActive,
    saveAll,
    runBuild,
    openProject,
    refreshProject,
    loadProjects,
    createFile,
    createFolder,
    renameFile,
    deleteFile,
    createProject,
    updateProjectMeta,
    updateBinding,
    loadCollections,
    loadDbRows,
    duplicateProject,
    deleteProject,
    exportProject,
    importProject,
    importProjectFolder,
    requestClose,
  };
}
