/**
 * PocketDB Web Studio — a calm, offline React IDE.
 *
 * Layout: one 48px header, a 232px explorer rail, the editor, the live
 * sandboxed preview with a compact output drawer, and a 24px status bar.
 *
 * The orchestrator only composes the feature modules. Persistence, the build
 * lifecycle, the SDK bridge and shortcuts live in `webstudio/useWebStudio.js`;
 * visual panes are separate presentational components.
 */
import { useCallback, useRef } from 'react';
import {
  AlertCircle, CheckCircle2, Code2, Columns2, Database, Download, Eye,
  FileCode2, FilePlus2, FolderOpen, FolderPlus, ListChecks, Map as MapIcon, PanelLeft,
  Play, RotateCcw, Save, Settings, SquareTerminal, Terminal, Upload, X,
} from 'lucide-react';
import useWebStudio from './webstudio/useWebStudio.js';
import useTerminal from './webstudio/useTerminal.js';
import { baseName, isVisibleProjectPath } from './webstudio/helpers.js';
import StudioHeader from './webstudio/StudioHeader.jsx';
import ExplorerRail from './webstudio/ExplorerRail.jsx';
import EditorPane from './webstudio/EditorPane.jsx';
import PreviewPane from './webstudio/PreviewPane.jsx';
import OutputDrawer from './webstudio/OutputDrawer.jsx';
import StudioStatusBar from './webstudio/StudioStatusBar.jsx';
import WelcomePane from './webstudio/WelcomePane.jsx';
import CommandPalette from './webstudio/CommandPalette.jsx';
import StudioDialogs from './webstudio/StudioDialogs.jsx';

export default function WebStudio({ db, dataDir = '', onClose }) {
  const studio = useWebStudio({ db, dataDir, onClose });
  const rowRef = useRef(null);
  const terminal = useTerminal({
    cwd: studio.project?.sourcePath || dataDir || '',
    active: studio.drawerOpen && studio.drawerTab === 'terminal',
  });

  const hasProject = Boolean(studio.project);
  const showEditor = studio.viewMode !== 'preview';
  const showPreview = studio.viewMode !== 'code';

  const openNewProject = useCallback(
    () => studio.setDialog({ kind: 'new-project' }),
    [studio]
  );
  const openManageProjects = useCallback(
    () => studio.setDialog({ kind: 'manage-projects' }),
    [studio]
  );
  const openSettings = useCallback(() => {
    if (studio.project) studio.setDialog({ kind: 'settings', project: studio.project });
    else studio.setDialog({ kind: 'new-project' });
  }, [studio]);
  const openCommands = useCallback(() => studio.setPalette('commands'), [studio]);
  const openFiles = useCallback(() => studio.setPalette('files'), [studio]);
  const openDrawerTab = useCallback(
    (tab) => {
      studio.setDrawerOpen(true);
      studio.setDrawerTab(tab);
      if (tab === 'terminal' && studio.drawerHeight < 240) studio.setDrawerHeight(300);
    },
    [studio]
  );
  const openProblems = useCallback(() => openDrawerTab('problems'), [openDrawerTab]);
  const openTerminal = useCallback(() => {
    if (!studio.project) {
      studio.showToast('Open or create a project to use the integrated terminal.', 'error');
      return;
    }
    openDrawerTab('terminal');
  }, [openDrawerTab, studio]);
  const useTemplate = useCallback(
    (template) => studio.setDialog({ kind: 'new-project', template }),
    [studio]
  );

  const openProblem = useCallback(
    (problem) => {
      if (problem?.file && studio.files[problem.file] !== undefined) {
        studio.openFile(problem.file, problem.line || 1);
      } else if (problem?.file) {
        studio.showToast(`Could not find ${problem.file}`, 'error');
      }
    },
    [studio]
  );

  const startPreviewResize = (event) => {
    event.preventDefault();
    const row = rowRef.current;
    if (!row) return;
    const onMove = (moveEvent) => {
      const rect = row.getBoundingClientRect();
      const pct = ((rect.right - moveEvent.clientX) / rect.width) * 100;
      studio.setPreviewPct(Math.min(72, Math.max(28, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startDrawerResize = (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = studio.drawerHeight;
    const onMove = (moveEvent) => {
      const next = startHeight + (startY - moveEvent.clientY);
      studio.setDrawerHeight(Math.min(Math.round(window.innerHeight * 0.65), Math.max(120, next)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (!db) return null;

  /* Commands are rebuilt per render; the palette only exists while open. */
  const commandItems = [
    { id: 'new-project', label: 'Project: New project', detail: 'offline template', icon: FolderPlus, run: openNewProject },
    { id: 'manage-projects', label: 'Project: Manage projects', icon: FolderPlus, run: openManageProjects },
    { id: 'import-folder', label: 'Project: Open React folder', detail: 'import from disk', icon: FolderOpen, run: () => studio.importProjectFolder() },
    { id: 'import-project', label: 'Project: Import from JSON', icon: Upload, run: () => studio.importProject() },
    { id: 'export-project', label: 'Project: Export to JSON', detail: studio.project?.name, icon: Download, run: () => studio.exportProject() },
    ...(hasProject
      ? [
          { id: 'new-file', label: 'File: New file', icon: FilePlus2, run: () => studio.setDialog({ kind: 'new-file' }) },
          { id: 'new-folder', label: 'File: New folder', icon: FolderPlus, run: () => studio.setDialog({ kind: 'new-folder' }) },
          { id: 'save', label: 'File: Save', detail: 'Ctrl+S', icon: Save, run: () => studio.saveActive() },
          { id: 'save-all', label: 'File: Save all', detail: 'Ctrl+Shift+S', icon: Save, run: () => studio.saveAll() },
          { id: 'settings', label: 'Project: Settings', icon: Settings, run: openSettings },
        ]
      : []),
    { id: 'run', label: 'Build: Run project', detail: 'Ctrl+Enter', icon: Play, run: () => studio.runBuild() },
    { id: 'reload', label: 'Preview: Reload', icon: RotateCcw, run: () => studio.runBuild({ silent: true }) },
    { id: 'toggle-explorer', label: 'View: Toggle explorer', detail: 'Ctrl+B', icon: PanelLeft, run: () => studio.setExplorerOpen((value) => !value) },
    { id: 'toggle-output', label: 'View: Toggle output', detail: 'Ctrl+`', icon: SquareTerminal, run: () => studio.setDrawerOpen((value) => !value) },
    { id: 'toggle-minimap', label: 'View: Toggle minimap', icon: MapIcon, run: () => studio.setMinimap((value) => !value) },
    { id: 'view-split', label: 'View: Split editor and preview', icon: Columns2, run: () => studio.setViewMode('split') },
    { id: 'view-code', label: 'View: Code only', icon: Code2, run: () => studio.setViewMode('code') },
    { id: 'view-preview', label: 'View: Preview only', icon: Eye, run: () => studio.setViewMode('preview') },
    { id: 'show-console', label: 'Output: Console', icon: SquareTerminal, run: () => openDrawerTab('console') },
    { id: 'show-problems', label: 'Output: Problems', icon: AlertCircle, run: () => openDrawerTab('problems') },
    { id: 'show-log', label: 'Output: Job log', icon: ListChecks, run: () => openDrawerTab('log') },
    { id: 'show-data', label: 'Output: DB data', icon: Database, run: () => openDrawerTab('data') },
    { id: 'show-terminal', label: 'Terminal: Focus integrated terminal', detail: 'offline shell', icon: Terminal, run: openTerminal },
    { id: 'close-studio', label: 'Web Studio: Close', detail: 'Alt+8', icon: X, run: () => studio.requestClose() },
  ];

  const fileItems = Object.keys(studio.files)
    .filter((path) => isVisibleProjectPath(path))
    .sort((a, b) => a.localeCompare(b))
    .map((path) => ({
      id: `file:${path}`,
      label: path,
      detail: baseName(path),
      icon: FileCode2,
      run: () => studio.openFile(path),
    }));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-studio-canvas text-studio-text">
      <StudioHeader
        project={studio.project}
        build={studio.build}
        isBuilding={studio.isBuilding}
        viewMode={studio.viewMode}
        onViewMode={studio.setViewMode}
        explorerOpen={studio.explorerOpen}
        onToggleExplorer={() => studio.setExplorerOpen((value) => !value)}
        onRun={() => studio.runBuild()}
        onTemplates={useTemplate}
        onOpenPalette={openCommands}
        onOpenFiles={openFiles}
        onOpenProjects={openManageProjects}
        onOpenSettings={openSettings}
        onOpenTerminal={openTerminal}
        onImport={() => studio.importProject()}
        onImportFolder={() => studio.importProjectFolder()}
        onExport={() => studio.exportProject()}
        onOpenJobLog={() => openDrawerTab('log')}
        onClose={() => studio.requestClose()}
      />

      <div className="flex min-h-0 flex-1">
        {studio.explorerOpen && (
          <ExplorerRail
            project={studio.project}
            projects={studio.projects}
            files={studio.files}
            activePath={studio.activePath}
            dirtyPaths={studio.dirtyPaths}
            collections={studio.collections}
            build={studio.build}
            isBuilding={studio.isBuilding}
            onOpenFile={studio.openFile}
            onNewFile={() => studio.setDialog({ kind: 'new-file' })}
            onNewFolder={() => studio.setDialog({ kind: 'new-folder' })}
            onRenameFile={(path) => studio.setDialog({ kind: 'rename-file', path })}
            onDeleteFile={(path) => studio.setConfirmState({ kind: 'delete-file', path })}
            onRefreshFiles={studio.refreshProject}
            onOpenProject={(id) => studio.openProject(id)}
            onNewProject={openNewProject}
            onManageProjects={openManageProjects}
            onUpdateBinding={studio.updateBinding}
            onRefreshCollections={studio.loadCollections}
            onOpenData={() => openDrawerTab('data')}
          />
        )}

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!hasProject ? (
            <WelcomePane
              projects={studio.projects}
              onNewProject={openNewProject}
              onUseTemplate={useTemplate}
              onImportProject={() => studio.importProject()}
              onImportFolder={() => studio.importProjectFolder()}
              onManageProjects={openManageProjects}
            />
          ) : (
            <>
              <div ref={rowRef} className="flex min-h-0 flex-1">
                <div
                  data-editor-pane
                  className={showEditor ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'hidden'}
                >
                  <EditorPane
                    openPaths={studio.openPaths}
                    activePath={studio.activePath}
                    files={studio.files}
                    binaryPaths={studio.binaryPaths}
                    dirtyPaths={studio.dirtyPaths}
                    minimap={studio.minimap}
                    onToggleMinimap={() => studio.setMinimap((value) => !value)}
                    onOpenFile={studio.openFile}
                    onCloseFile={studio.closeFile}
                    onChange={studio.updateFile}
                    onMount={studio.onEditorMount}
                    onNewFile={() => studio.setDialog({ kind: 'new-file' })}
                    onQuickOpen={openFiles}
                  />
                </div>

                {studio.viewMode === 'split' && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize preview"
                    title="Drag to resize preview"
                    onMouseDown={startPreviewResize}
                    className="w-[3px] shrink-0 cursor-col-resize bg-studio-line transition-colors hover:bg-emerald-400/40"
                  />
                )}

                <div
                  data-preview-pane
                  className={
                    !showPreview
                      ? 'hidden'
                      : studio.viewMode === 'split'
                        ? 'flex min-h-0 flex-col'
                        : 'flex min-h-0 flex-1 flex-col'
                  }
                  style={
                    showPreview && studio.viewMode === 'split'
                      ? { width: `${studio.previewPct}%`, minWidth: 320 }
                      : undefined
                  }
                >
                  <PreviewPane
                    project={studio.project}
                    previewUrl={studio.previewUrl}
                    build={studio.build}
                    isBuilding={studio.isBuilding}
                    device={studio.device}
                    onDevice={studio.setDevice}
                    autoRun={studio.autoRun}
                    onToggleAutoRun={studio.toggleAutoRun}
                    onReload={() => studio.runBuild({ silent: true })}
                    onRun={() => studio.runBuild()}
                    iframeRef={studio.iframeRef}
                    onOpenProblems={openProblems}
                  />

                  <OutputDrawer
                    open={studio.drawerOpen}
                    tab={studio.drawerTab}
                    onTab={openDrawerTab}
                    onToggle={() => studio.setDrawerOpen((value) => !value)}
                    consoleLogs={studio.consoleLogs}
                    problems={studio.problems}
                    history={studio.history}
                    project={studio.project}
                    dbRows={studio.dbRows}
                    dbTotal={studio.dbTotal}
                    dbLoading={studio.dbLoading}
                    dbError={studio.dbError}
                    terminal={terminal}
                    height={studio.drawerHeight}
                    onStartResize={startDrawerResize}
                    onClearConsole={studio.clearConsole}
                    onRefreshDb={studio.loadDbRows}
                    onOpenProblem={openProblem}
                  />
                </div>
              </div>

              {studio.viewMode === 'code' && (
                <OutputDrawer
                  open={studio.drawerOpen}
                  tab={studio.drawerTab}
                  onTab={openDrawerTab}
                  onToggle={() => studio.setDrawerOpen((value) => !value)}
                  consoleLogs={studio.consoleLogs}
                  problems={studio.problems}
                  history={studio.history}
                  project={studio.project}
                  dbRows={studio.dbRows}
                  dbTotal={studio.dbTotal}
                  dbLoading={studio.dbLoading}
                  dbError={studio.dbError}
                  terminal={terminal}
                  height={studio.drawerHeight}
                  onStartResize={startDrawerResize}
                  onClearConsole={studio.clearConsole}
                  onRefreshDb={studio.loadDbRows}
                  onOpenProblem={openProblem}
                />
              )}
            </>
          )}
        </main>
      </div>

      <StudioStatusBar
        dataDir={dataDir}
        db={studio.db}
        build={studio.build}
        isBuilding={studio.isBuilding}
        version={studio.version}
        onOpenPalette={openCommands}
      />

      {studio.toast && (
        <div
          className={`fixed bottom-10 left-1/2 z-[80] flex max-w-sm -translate-x-1/2 items-start gap-2 rounded-lg border px-3 py-2 text-[11px] shadow-lg ${
            studio.toast.kind === 'error'
              ? 'border-rose-500/30 bg-[#1b1015] text-rose-200'
              : 'border-emerald-500/25 bg-[#0d1a16] text-emerald-100'
          }`}
        >
          {studio.toast.kind === 'error'
            ? <AlertCircle size={13} className="mt-0.5 shrink-0 text-rose-300" />
            : <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-400" />}
          <span className="min-w-0 break-words">{studio.toast.text}</span>
          <button
            type="button"
            onClick={() => studio.setToast(null)}
            aria-label="Dismiss notification"
            className="ml-1 shrink-0 rounded p-0.5 text-current opacity-60 transition-opacity hover:opacity-100"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {studio.palette && (
        <CommandPalette
          mode={studio.palette}
          items={studio.palette === 'files' ? fileItems : commandItems}
          onClose={() => studio.setPalette(null)}
        />
      )}

      <StudioDialogs
        dialog={studio.dialog}
        confirmState={studio.confirmState}
        projects={studio.projects}
        activeProjectId={studio.activeProjectId}
        files={studio.files}
        onCancelDialog={() => studio.setDialog(null)}
        onCancelConfirm={() => studio.setConfirmState(null)}
        onCreateProject={studio.createProject}
        onUpdateProject={async (values) => {
          await studio.updateProjectMeta(values, { silent: false });
          studio.setDialog(null);
        }}
        onNewProject={openNewProject}
        onOpenProject={(id) => studio.openProject(id)}
        onImportProject={() => studio.importProject()}
        onImportFolder={() => studio.importProjectFolder()}
        onExportProject={(project) => studio.exportProject(project)}
        onRequestDuplicateProject={(project) => studio.setDialog({ kind: 'duplicate-project', project })}
        onDuplicateProject={studio.duplicateProject}
        onRequestDeleteProject={(project) => studio.setConfirmState({ kind: 'delete-project', project })}
        onDeleteProject={studio.deleteProject}
        onCreateFile={studio.createFile}
        onCreateFolder={studio.createFolder}
        onRenameFile={studio.renameFile}
        onDeleteFile={studio.deleteFile}
        onSaveAll={studio.saveAll}
        onSaveFile={studio.saveFile}
        onForceCloseFile={studio.forceCloseFile}
        onCloseStudio={onClose}
      />
    </div>
  );
}
