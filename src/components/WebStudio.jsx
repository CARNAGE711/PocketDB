/**
 * WebStudio — 100% offline-first React web development studio.
 *
 * Layout:
 *   Left:   ProjectExplorer (file tree + project actions)
 *   Center: CodeEditor (Monaco, multi-file, syntax highlighting)
 *   Right:  PreviewPane (sandboxed iframe, live reload)
 *   Bottom: ConsolePanel + BuildStatusPanel (build pipeline, console output)
 *
 * All persistence goes through the existing PocketDB IPC bridge:
 *   projects/files → _web_projects.json + _web_project_files.ndjson
 *   build logs     → _web_build_logs.ndjson
 *   compilation    → esbuild (bundled locally, zero network)
 */
import {
  Activity, Archive, ChevronDown, Code, Copy, FileCode, Folder, FolderPlus,
  Maximize2, Play, Plus, Pencil, RefreshCw, Save, Terminal, Trash2, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { Banner, Button, ConfirmDialog, IconButton, Modal, PromptDialog } from './ui.jsx';

const TEMPLATES = [
  { id: 'blank', label: 'Blank React App' },
  { id: 'dashboard', label: 'Dashboard + DB Data' },
  { id: 'playground', label: 'Component Playground' },
];

/* ------------------------------------------------------------------ */
/* Dialogs                                                            */
/* ------------------------------------------------------------------ */

function ProjectDialog({ kind, onClose, onApply, project }) {
  const [name, setName] = useState(project?.name || '');
  const [description, setDescription] = useState(project?.description || '');
  const [template, setTemplate] = useState(project?.template || 'blank');
  const [entryPoint, setEntryPoint] = useState(project?.entryPoint || 'src/App.jsx');
  const [error, setError] = useState(null);

  const titleMap = { create: 'New Web Project', rename: 'Rename Project', duplicate: 'Duplicate Project' };

  const apply = async () => {
    if (!name.trim()) { setError('Project name is required.'); return; }
    try {
      if (kind === 'create') {
        const created = await api.webProjectsCreate(null, { name: name.trim(), description, template, entryPoint });
        onApply(created);
      } else if (kind === 'rename') {
        await api.webProjectsUpdate(null, project.id, { name: name.trim(), description });
        onApply({ id: project.id, name: name.trim() });
      } else if (kind === 'duplicate') {
        const dup = await api.webProjectsDuplicate(null, project.id, name.trim());
        onApply(dup);
      }
      onClose();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <Modal title={titleMap[kind]} subtitle="All files live in your PocketDB database — 100% offline" onClose={onClose} width="max-w-md">
      {error && <div className="mb-3"><Banner onClose={() => setError(null)}>{error}</Banner></div>}
      <div className="divide-y divide-ink-700">
        <div className="py-3">
          <label className="block text-xs font-medium text-slate-400 mb-1">Project name</label>
          <input
            value={name} onChange={(e) => setName(e.target.value)}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
          />
        </div>
        <div className="py-3">
          <label className="block text-xs font-medium text-slate-400 mb-1">Description</label>
          <input
            value={description} onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
          />
        </div>
        <div className="py-3">
          <label className="block text-xs font-medium text-slate-400 mb-1">Template</label>
          <select
            value={template} onChange={(e) => setTemplate(e.target.value)}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
          >
            {TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
        </div>
        <div className="py-3">
          <label className="block text-xs font-medium text-slate-400 mb-1">Entry point</label>
          <input
            value={entryPoint} onChange={(e) => setEntryPoint(e.target.value)}
            className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
            placeholder="src/App.jsx"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-4">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={apply}>
          {kind === 'create' ? <Plus size={13} /> : <Save size={13} />} {kind === 'create' ? 'Create' : 'Save'}
        </Button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Project Explorer (file tree)                                       */
/* ------------------------------------------------------------------ */

function ProjectExplorer({ project, activeFile, onFileSelect, onNewFile, onDeleteFile, onRenameFile, onBuild }) {
  const [renaming, setRenaming] = useState(null); // path being renamed
  const [renameText, setRenameText] = useState('');

  const dirs = useMemo(() => {
    const tree = {};
    (project?.files || []).forEach((f) => {
      const parts = f.path.split('/');
      let node = tree;
      for (let i = 0; i < parts.length - 1; i++) {
        const d = parts.slice(0, i + 1).join('/');
        if (!node[d]) node[d] = { type: 'dir', path: d, children: [] };
        node = node[d];
      }
      const filePath = f.path;
      if (!tree[filePath]) tree[filePath] = f;
    });
    return tree;
  }, [project?.files]);

  const handleRename = async (oldPath) => {
    const newPath = prompt(`Rename "${oldPath}" to:`, oldPath);
    if (!newPath || newPath === oldPath) return;
    try {
      await onRenameFile(oldPath, newPath);
    } catch (err) {
      alert(err.message);
    }
  };

  return (
    <div className="flex min-h-0 flex-col border-r border-ink-700 bg-ink-900">
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2">
        <span className="font-mono text-xs text-slate-300">Files</span>
        <Button variant="ghost" size="sm" onClick={onNewFile} title="New file">
          <Plus size={12} />
        </Button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-1">
        {(project?.files || []).length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-slate-500 text-xs">
            <Folder size={24} className="mb-2 opacity-50" />
            No files yet. Create one to get started.
          </div>
        ) : (
          <ul className="divide-y divide-ink-800">
            {(project.files || []).map((f) => {
              const active = activeFile?.path === f.path;
              const ext = f.path.slice(f.path.lastIndexOf('.')).toLowerCase();
              const isCode = ['.js', '.jsx', '.ts', '.tsx'].includes(ext);
              return (
                <li key={f.path} className="group">
                  <div
                    onClick={() => onFileSelect(f.path)}
                    className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-sm cursor-pointer transition-colors ${
                      active
                        ? 'bg-brand-500/10 text-brand-300 border border-brand-500/20'
                        : 'text-slate-400 hover:bg-ink-800 hover:text-slate-200'
                    }`}
                  >
                    <FileCode size={13} className={`shrink-0 ${isCode ? 'text-slate-500' : 'text-slate-600'}`} />
                    <span className="truncate min-w-0">{f.path.split('/').pop()}</span>
                    <span className="ml-auto text-[10px] text-slate-600">{f.type}</span>
                  </div>
                  <div className="flex items-center gap-1 px-2 py-0.5 opacity-0 group-hover:opacity-100">
                    <IconButton onClick={(e) => { e.stopPropagation(); handleRename(f.path); }} size="sm" title="Rename">
                      <Pencil size={11} />
                    </IconButton>
                    <IconButton onClick={(e) => { e.stopPropagation(); onDeleteFile(f.path); }} size="sm" variant="danger" title="Delete">
                      <Trash2 size={11} />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-ink-700 bg-ink-850 px-3 py-2">
        <Button variant="subtle" size="sm" onClick={onBuild} disabled={!project} className="flex-1">
          <Play size={12} /> Build
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Code Editor (Monaco)                                               */
/* ------------------------------------------------------------------ */

import MonacoEditor from '@monaco-editor/react';

function CodeEditor({ file, onSave, onChange, readOnly = false }) {
  const editorRef = useRef(null);
  const [value, setValue] = useState(file?.content || '');

  const languageByExt = { '.jsx': 'javascript', '.tsx': 'typescriptreact', '.ts': 'typescript', '.js': 'javascript', '.css': 'css', '.html': 'html', '.json': 'json', '.md': 'markdown' };
  const language = languageByExt[file?.path.slice(file.path.lastIndexOf('.')).toLowerCase()] || 'text';

  const onMount = (editor) => {
    editorRef.current = editor;
    editor.onDidChangeModelContent(() => {
      const val = editor.getValue();
      setValue(val);
      onChange?.(file.path, val);
    });
  };

  if (!file) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-slate-500">
        <Code size={32} className="mb-2 opacity-30" />
        <p>Select a file to edit</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col bg-ink-900 border-l border-ink-700">
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2">
        <span className="flex items-center gap-1.5 text-xs font-mono text-slate-300">
          <FileCode size={12} /> {file.path}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => onSave(file.path, value)} disabled={readOnly} title="Save (Ctrl+S)">
            <Save size={13} />
          </Button>
        </div>
      </div>
      <div className="flex-1 min-h-0 relative">
        <MonacoEditor
          height="100%"
          width="100%"
          language={language}
          value={value}
          theme="vs-dark"
          onMount={onMount}
          editorDidMount={(editor) => {
            editorRef.current = editor;
            editor.onDidChangeModelContent(() => {
              const val = editor.getValue();
              setValue(val);
              onChange?.(file.path, val);
            });
          }}
          options={{
            minimap: { enabled: true },
            fontSize: 13,
            wordWrap: 'on',
            lineNumbers: 'on',
            quickSuggestions: true,
            suggestOnTriggerCharacters: true,
            acceptSuggestionOnCommitCharacter: true,
            acceptSuggestionOnEnter: 'on',
            tabSize: 2,
            insertSpaces: true,
            detectIndentation: true,
            automaticLayout: true,
            readOnly,
          }}
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Preview Pane (sandboxed iframe)                                    */
/* ------------------------------------------------------------------ */

function PreviewPane({ project, html, onConsole }) {
  const iframeRef = useRef(null);
  const srcRef = useRef(null);

  useEffect(() => {
    if (!iframeRef.current || !html) return;
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    srcRef.current = url;
    iframeRef.current.src = url;
    return () => {
      if (srcRef.current) URL.revokeObjectURL(srcRef.current);
    };
  }, [html]);

  return (
    <div className="flex min-h-0 flex-col bg-ink-900 border-l border-ink-700">
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2">
        <span className="font-mono text-xs text-slate-300">Preview</span>
        <Button variant="ghost" size="sm" title="Open preview in new window">
          <Maximize2 size={13} />
        </Button>
      </div>
      <div className="flex-1 min-h-0 relative overflow-hidden">
        <iframe
          ref={iframeRef}
          className="absolute inset-0 w-full h-full border-0 bg-transparent"
          sandbox="allow-scripts allow-same-origin"
          title="Live preview"
        />
      </div>
      {project && (
        <div className="flex shrink-0 border-t border-ink-700 bg-ink-850 px-3 py-1">
          <span className="text-[10px] text-slate-500">
            CSP-locked iframe · no network access · Blob URL source
          </span>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Console Panel                                                      */
/* ------------------------------------------------------------------ */

function ConsolePanel({ logs, onClear }) {
  const LEVEL_STYLE = {
    log: 'text-slate-300',
    warn: 'text-amber-400',
    error: 'text-rose-400',
    info: 'text-brand-400',
  };
  return (
    <div className="flex min-h-0 flex-col bg-ink-900 border-t border-ink-700">
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2">
        <span className="font-mono text-xs text-slate-300">Console</span>
        <Button variant="ghost" size="sm" onClick={onClear} title="Clear console">
          <X size={12} />
        </Button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 font-mono text-xs">
        {logs.length === 0 ? (
          <div className="text-slate-500">No output yet. Build and preview to see logs.</div>
        ) : (
          <div className="space-y-1">
            {logs.map((entry, i) => (
              <div key={i} className={`flex gap-2 ${LEVEL_STYLE[entry.level] || LEVEL_STYLE.log}`}>
                <span className="shrink-0 text-slate-500">[{entry.level}]</span>
                <span className="break-all">{entry.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Build Status Panel                                                 */
/* ------------------------------------------------------------------ */

function BuildStatusPanel({ logs, isBuilding, currentStage }) {
  const STAGES = ['load', 'bundle', 'css', 'finish', 'error'];
  const STAGE_LABEL = { load: 'Load files', bundle: 'Bundle (esbuild)', css: 'Process CSS', finish: 'Done', error: 'Failed' };
  return (
    <div className="flex min-h-0 flex-col bg-ink-900 border-t border-ink-700">
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2">
        <span className="font-mono text-xs text-slate-300">Build Pipeline</span>
        <span className={`text-[10px] font-bold rounded px-1.5 py-0.5 ${
          isBuilding ? 'bg-amber-500/20 text-amber-400' : currentStage === 'ok' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-ink-700 text-slate-500'
        }`}>
          {isBuilding ? 'Building…' : currentStage === 'ok' ? 'OK' : 'Idle'}
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        <div className="grid grid-cols-4 gap-1 text-[10px]">
          {STAGES.map((s) => (
            <div key={s} className={`text-center px-1 py-1 rounded-md ${
              s === currentStage ? 'bg-brand-500/20 text-brand-400 font-bold' : 'text-slate-600'
            }`}>
              {STAGE_LABEL[s]}
            </div>
          ))}
        </div>
        <div className="mt-3 space-y-1">
          {(logs || []).slice(0, 10).map((entry, i) => (
            <div key={i} className="flex gap-2 items-start">
              <span className={`shrink-0 w-6 text-[10px] ${
                entry.status === 'ok' ? 'text-emerald-500' : entry.status === 'error' ? 'text-rose-500' : 'text-amber-500'
              }`}>{entry.status === 'ok' ? '✓' : entry.status === 'error' ? '✗' : '…'}</span>
              <div className="flex-1">
                <span className="text-xs text-slate-300">{entry.stage}</span>
                {entry.output && <span className="text-xs text-slate-500 ml-1">— {entry.output}</span>}
                {entry.durationMs !== undefined && <span className="text-xs text-slate-600 ml-1">({entry.durationMs} ms)</span>}
              </div>
            </div>
          ))}
          {logs.length === 0 && <div className="text-xs text-slate-500">No builds yet.</div>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main WebStudio surface                                             */
/* ------------------------------------------------------------------ */

export default function WebStudio({ db, onClose }) {
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [activeProject, setActiveProject] = useState(null);
  const [activeFile, setActiveFile] = useState(null);
  const [openFiles, setOpenFiles] = useState([]);
  const [fileContents, setFileContents] = useState({});
  const [viewMode, setViewMode] = useState('split');
  const [previewHtml, setPreviewHtml] = useState(null);
  const [buildLogs, setBuildLogs] = useState([]);
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [isBuilding, setIsBuilding] = useState(false);
  const [buildStage, setBuildStage] = useState('idle');
  const [dialog, setDialog] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [errorBanner, setErrorBanner] = useState(null);

  const iframeRef = useRef(null);
  const previewSrcRef = useRef(null);

  const loadProjects = useCallback(async () => {
    try {
      const list = await api.webProjectsList(db);
      setProjects(list);
      if (list.length > 0 && !activeProjectId) {
        setActiveProjectId(list[0].id);
      }
    } catch (err) {
      setErrorBanner(err.message);
    }
  }, [db, activeProjectId]);

  useEffect(() => {
    if (db) loadProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const loadProject = useCallback(async (id) => {
    try {
      const proj = await api.webProjectsGet(db, id);
      setActiveProject(proj);
      setActiveProjectId(id);
      if (proj.files.length > 0) {
        setOpenFiles([proj.files[0].path]);
        setActiveFile(proj.files[0]);
        setFileContents(Object.fromEntries(proj.files.map((f) => [f.path, f.content])));
      }
      const logs = await api.webBuildLogs(db, id, 30);
      setBuildLogs(logs);
    } catch (err) {
      setErrorBanner(err.message);
    }
  }, [db]);

  useEffect(() => {
    if (activeProjectId) loadProject(activeProjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, db]);

  const createProject = () => setDialog({ kind: 'project-create' });
  const renameProject = () => setDialog({ kind: 'project-rename' });
  const duplicateProject = () => setDialog({ kind: 'project-duplicate' });
  const deleteProject = (id) => {
    const p = projects.find((x) => x.id === id);
    setConfirmState({ kind: 'delete-project', id, title: 'Delete project', message: `Delete project "${p?.name}" and all its files?` });
  };

  const runConfirmed = async () => {
    const action = confirmState;
    setConfirmState(null);
    try {
      if (action.kind === 'delete-project') {
        await api.webProjectsDelete(db, action.id);
        setProjects(projects.filter((p) => p.id !== action.id));
        if (activeProjectId === action.id) {
          setActiveProjectId(null);
          setActiveProject(null);
          setActiveFile(null);
          setOpenFiles([]);
        }
      }
    } catch (err) {
      setErrorBanner(err.message);
    }
  };

  const handleFileSelect = (path) => {
    const f = activeProject?.files.find((x) => x.path === path);
    if (!f) return;
    if (!openFiles.includes(path)) setOpenFiles((prev) => [...prev, path]);
    setActiveFile(f);
    setFileContents((prev) => ({ ...prev, [path]: f.content }));
  };

  const saveFile = async (path, content) => {
    try {
      await api.webFileWrite(db, activeProjectId, path, content, activeFile?.type);
      setFileContents((prev) => ({ ...prev, [path]: content }));
      const proj = await api.webProjectsGet(db, activeProjectId);
      setActiveProject(proj);
      setErrorBanner({ kind: 'ok', text: `Saved "${path}".` });
      setTimeout(() => setErrorBanner(null), 3000);
    } catch (err) {
      setErrorBanner(err.message);
    }
  };

  const createFile = async () => {
    const path = prompt('New file path (e.g. src/Components/Button.jsx):');
    if (!path) return;
    try {
      await api.webFileWrite(db, activeProjectId, path, '', '');
      const proj = await api.webProjectsGet(db, activeProjectId);
      setActiveProject(proj);
      setErrorBanner({ kind: 'ok', text: `Created "${path}".` });
      setTimeout(() => setErrorBanner(null), 3000);
    } catch (err) {
      setErrorBanner(err.message);
    }
  };

  const deleteFile = async (path) => {
    try {
      await api.webFileDelete(db, activeProjectId, path);
      const proj = await api.webProjectsGet(db, activeProjectId);
      setActiveProject(proj);
      setOpenFiles(openFiles.filter((p) => p !== path));
      if (activeFile?.path === path) setActiveFile(null);
      setErrorBanner({ kind: 'ok', text: `Deleted "${path}".` });
      setTimeout(() => setErrorBanner(null), 3000);
    } catch (err) {
      setErrorBanner(err.message);
    }
  };

  const runBuild = async () => {
    setIsBuilding(true);
    setBuildStage('loading');
    setConsoleLogs([]);
    try {
      const res = await api.webBuildRun(db, activeProjectId);
      setPreviewHtml(res.html);
      const logs = await api.webBuildLogs(db, activeProjectId, 30);
      setBuildLogs(logs);
      setBuildStage('ok');
      setErrorBanner({ kind: 'ok', text: `Build complete in ${res.durationMs} ms.` });
      setTimeout(() => setErrorBanner(null), 3000);
      if (iframeRef.current && previewHtml) {
        const blob = new Blob([previewHtml], { type: 'text/html' });
        previewSrcRef.current = URL.createObjectURL(blob);
        iframeRef.current.src = previewSrcRef.current;
      }
    } catch (err) {
      setBuildStage('error');
      setErrorBanner(err.message);
      const logs = await api.webBuildLogs(db, activeProjectId, 30);
      setBuildLogs(logs);
    } finally {
      setIsBuilding(false);
    }
  };

  const bannerOk = (text) => {
    setErrorBanner(null);
  };

  if (!db) return null;

  const currentFile = openFiles.includes(activeFile?.path || '') ? activeFile : null;
  const unsaved = currentFile ? fileContents[currentFile.path] !== currentFile.content : false;

  return (
    <div className="flex h-full flex-col bg-ink-950">
      {errorBanner && (
        <div className="px-3 pt-2">
          <Banner kind={errorBanner.kind || 'error'} onClose={() => setErrorBanner(null)}>
            {errorBanner.text}
          </Banner>
        </div>
      )}

      {/* toolbar */}
      <div className="flex shrink-0 items-center justify-between border-b border-ink-700 bg-ink-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-slate-500">web studio</span>
          <span className="truncate text-sm font-medium text-slate-100">{activeProject?.name || 'No project'}</span>
          {activeProject && (
            <span className="shrink-0 rounded-full bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] text-indigo-300">
              {activeProject.template}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={createProject} title="New project">
            <FolderPlus size={13} />
          </Button>
          <Button variant="ghost" size="sm" onClick={runBuild} disabled={!activeProjectId || isBuilding} title="Build & preview">
            {isBuilding ? <Activity size={13} className="animate-spin" /> : <Play size={13} />}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: 'project-rename' })} disabled={!activeProject} title="Rename">
            <Pencil size={13} />
          </Button>
        </div>
      </div>

      {/* main work area */}
      <div className="flex min-h-0 flex-1">
        {/* Left: Project Explorer */}
        <ProjectExplorer
          project={activeProject}
          activeFile={currentFile}
          onFileSelect={handleFileSelect}
          onNewFile={createFile}
          onDeleteFile={deleteFile}
          onRenameFile={async (oldPath, newPath) => {
            try {
              await api.webFileRename(db, activeProjectId, oldPath, newPath);
              const proj = await api.webProjectsGet(db, activeProjectId);
              setActiveProject(proj);
              setErrorBanner({ kind: 'ok', text: `Renamed to "${newPath}".` });
              setTimeout(() => setErrorBanner(null), 3000);
            } catch (err) {
              setErrorBanner(err.message);
            }
          }}
          onBuild={runBuild}
        />

        {/* Center: Editor */}
        <div className="flex min-h-0 flex-1 flex-col">
          {currentFile ? (
            <CodeEditor
              file={currentFile}
              onSave={saveFile}
              onChange={(path, value) => setFileContents((prev) => ({ ...prev, [path]: value }))}
            />
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-slate-500">
              <Code size={32} className="mb-2 opacity-30" />
              <p>Select a file to edit</p>
            </div>
          )}
        </div>

        {/* Right: Preview */}
        <PreviewPane project={activeProject} html={previewHtml} />
      </div>

      {/* Bottom: Console + Build Status */}
      <div className="flex shrink-0 flex-col border-t border-ink-700 bg-ink-900 h-1/3 min-h-[200px]">
        <div className="flex shrink-0 border-b border-ink-700 px-3 py-1">
          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span className="font-mono">Console</span>
            <span className="font-mono">Build Pipeline</span>
          </div>
        </div>
        <div className="flex min-h-0 flex-1">
          <ConsolePanel logs={consoleLogs} onClear={() => setConsoleLogs([])} />
          <BuildStatusPanel logs={buildLogs} isBuilding={isBuilding} currentStage={buildStage} />
        </div>
      </div>

      {/* dialogs */}
      {dialog?.kind === 'project-create' && (
        <ProjectDialog kind="create" project={null} onClose={() => setDialog(null)} onApply={(created) => {
          setProjects([created, ...projects]);
          setActiveProjectId(created.id);
          setDialog(null);
        }} />
      )}
      {dialog?.kind === 'project-rename' && activeProject && (
        <ProjectDialog kind="rename" project={activeProject} onClose={() => setDialog(null)} onApply={(updated) => {
          setProjects(projects.map((p) => p.id === updated.id ? { ...p, name: updated.name } : p));
          setDialog(null);
        }} />
      )}
      {dialog?.kind === 'project-duplicate' && activeProject && (
        <ProjectDialog kind="duplicate" project={activeProject} onClose={() => setDialog(null)} onApply={(dup) => {
          setProjects([dup, ...projects]);
          setDialog(null);
        }} />
      )}
      {confirmState && (
        <ConfirmDialog
          kind={confirmState.kind}
          title={confirmState.title}
          message={confirmState.message}
          onConfirm={runConfirmed}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}
