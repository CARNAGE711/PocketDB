/**
 * StudioDialogs — every modal surface for Web Studio.
 *
 * Kept in one feature module so the orchestrator stays a layout file:
 * project create/settings/manage, file/folder prompts and the unsaved-edit or
 * destructive-action confirmations.
 */
import { useEffect, useState } from 'react';
import {
  AlertTriangle, Check, Copy, Download, FolderOpen, FolderPlus,
  Layers, Plus, Save, Trash2, Upload,
} from 'lucide-react';
import { TEMPLATES } from './helpers.js';
import { Field, StudioButton, StudioModal, inputClass } from './primitives.jsx';

/* ------------------------------------------------------------------ */
/* Prompts                                                            */
/* ------------------------------------------------------------------ */

function TextPromptDialog({
  title,
  subtitle,
  label,
  initialValue = '',
  placeholder,
  submitLabel = 'OK',
  validate,
  onCancel,
  onSubmit,
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = value.trim();
    const nextError = validate?.(trimmed);
    if (nextError) return setError(nextError);
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <StudioModal
      title={title}
      subtitle={subtitle}
      onClose={onCancel}
      width="max-w-md"
      footer={
        <>
          <StudioButton variant="ghost" onClick={onCancel}>Cancel</StudioButton>
          <StudioButton variant="primary" onClick={submit} disabled={busy || !value.trim()}>
            {busy ? 'Working…' : submitLabel}
          </StudioButton>
        </>
      }
    >
      <Field label={label || 'Value'} hint={error || undefined}>
        <input
          autoFocus
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => event.key === 'Enter' && submit()}
          placeholder={placeholder}
          spellCheck={false}
          className={inputClass}
        />
      </Field>
    </StudioModal>
  );
}

/* ------------------------------------------------------------------ */
/* Project form                                                       */
/* ------------------------------------------------------------------ */

function ProjectFormDialog({ mode, project, initialTemplate = 'blank', onCancel, onSubmit }) {
  const [name, setName] = useState(project?.name || '');
  const [description, setDescription] = useState(project?.description || '');
  const [template, setTemplate] = useState(initialTemplate || project?.template || 'blank');
  const [entryPoint, setEntryPoint] = useState(project?.entryPoint || 'src/main.jsx');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const isCreate = mode === 'create';

  const submit = async () => {
    if (!name.trim()) return setError('Project name is required.');
    if (!entryPoint.trim()) return setError('Entry point is required.');
    setBusy(true);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        template,
        entryPoint: entryPoint.trim().replace(/^\/+/, ''),
      });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <StudioModal
      title={isCreate ? 'New web project' : 'Project settings'}
      subtitle={isCreate ? 'Project files, compiler and preview stay 100% offline' : project?.name}
      onClose={onCancel}
      width="max-w-xl"
      footer={
        <>
          <StudioButton variant="ghost" onClick={onCancel}>Cancel</StudioButton>
          <StudioButton variant="primary" onClick={submit} disabled={busy}>
            {isCreate ? <><Plus size={13} /> Create project</> : <><Save size={13} /> Save</>}
          </StudioButton>
        </>
      }
    >
      {error && (
        <div className="mb-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      <div className="space-y-3.5">
        <Field label="Project name">
          <input
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            className={inputClass}
          />
        </Field>

        <Field label="Description" hint="Optional — shown in the project switcher.">
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            className={inputClass}
          />
        </Field>

        {isCreate && (
          <Field label="Starter template">
            <div className="grid gap-1.5">
              {TEMPLATES.map((item) => {
                const active = template === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTemplate(item.id)}
                    className={`flex items-center gap-2.5 rounded-md border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-emerald-500/35 bg-emerald-500/[0.08]'
                        : 'border-studio-line bg-white/[0.02] hover:border-studio-lineStrong hover:bg-studio-hover'
                    }`}
                  >
                    <Layers size={13} className={active ? 'shrink-0 text-emerald-300' : 'shrink-0 text-studio-faint'} />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[12px] ${active ? 'text-slate-100' : 'text-studio-text'}`}>
                        {item.label}
                      </span>
                      <span className="block truncate text-[10px] text-studio-faint">{item.description}</span>
                    </span>
                    {active && <Check size={13} className="shrink-0 text-emerald-400" />}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        <Field label="Entry point" hint="The module esbuild compiles and mounts into the preview.">
          <input
            value={entryPoint}
            onChange={(event) => setEntryPoint(event.target.value)}
            spellCheck={false}
            placeholder="src/main.jsx"
            className={`${inputClass} font-mono text-[12px]`}
          />
        </Field>
      </div>
    </StudioModal>
  );
}

/* ------------------------------------------------------------------ */
/* Manage projects                                                    */
/* ------------------------------------------------------------------ */

function ManageProjectsDialog({
  projects,
  activeProjectId,
  onCancel,
  onNewProject,
  onImportProject,
  onImportFolder,
  onOpenProject,
  onDuplicateProject,
  onExportProject,
  onDeleteProject,
}) {
  return (
    <StudioModal
      title="Projects"
      subtitle="Stored inside the active PocketDB database. Imported folders keep their source path for builds and the terminal."
      onClose={onCancel}
      width="max-w-2xl"
      footer={
        <>
          <StudioButton variant="ghost" onClick={onImportProject}>
            <Upload size={12} /> Import JSON
          </StudioButton>
          <StudioButton variant="subtle" onClick={onImportFolder}>
            <FolderOpen size={12} /> Open React folder
          </StudioButton>
          <StudioButton variant="primary" onClick={onNewProject}>
            <Plus size={13} /> New project
          </StudioButton>
        </>
      }
    >
      {projects.length === 0 ? (
        <div className="rounded-lg border border-dashed border-studio-lineStrong px-6 py-10 text-center">
          <FolderPlus size={20} className="mx-auto mb-2 text-studio-faint" />
          <p className="text-[12px] text-studio-text">No projects yet</p>
          <p className="mt-1 text-[10.5px] text-studio-faint">
            Create a starter project, open a React folder from disk, or import a project JSON file.
          </p>
        </div>
      ) : (
        <div className="space-y-1.5">
          {projects.map((item) => {
            const active = item.id === activeProjectId;
            return (
              <div
                key={item.id}
                className={`group flex items-center gap-2.5 rounded-md border px-3 py-2 transition-colors ${
                  active
                    ? 'border-emerald-500/25 bg-emerald-500/[0.06]'
                    : 'border-studio-line bg-white/[0.02] hover:border-studio-lineStrong'
                }`}
              >
                <FolderOpen size={14} className={active ? 'shrink-0 text-emerald-300' : 'shrink-0 text-studio-faint'} />
                <button
                  type="button"
                  onClick={() => onOpenProject(item.id)}
                  className="min-w-0 flex-1 text-left"
                  title={item.sourcePath || undefined}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] text-slate-100">{item.name}</span>
                    {active && (
                      <span className="shrink-0 rounded bg-emerald-500/12 px-1 py-px text-[9px] text-emerald-300">
                        open
                      </span>
                    )}
                    {item.sourcePath && (
                      <span className="shrink-0 rounded bg-sky-500/10 px-1 py-px text-[9px] text-sky-300/90">
                        folder
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[10px] text-studio-faint">
                    {item.sourcePath
                      ? item.sourcePath
                      : `${item.template || 'blank'} · ${item.dataCollection || 'sample-data'}`}{' '}
                    · {item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : '—'}
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                  <StudioButton variant="ghost" className="h-6 w-6 px-0" title="Duplicate project" aria-label={`Duplicate ${item.name}`} onClick={() => onDuplicateProject(item)}>
                    <Copy size={12} />
                  </StudioButton>
                  <StudioButton variant="ghost" className="h-6 w-6 px-0" title="Export project" aria-label={`Export ${item.name}`} onClick={() => onExportProject(item)}>
                    <Download size={12} />
                  </StudioButton>
                  <StudioButton variant="ghost" className="h-6 w-6 px-0 text-rose-300/80 hover:text-rose-300" title="Delete project" aria-label={`Delete ${item.name}`} onClick={() => onDeleteProject(item)}>
                    <Trash2 size={12} />
                  </StudioButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </StudioModal>
  );
}

/* ------------------------------------------------------------------ */
/* Confirmations                                                      */
/* ------------------------------------------------------------------ */

function UnsavedDialog({ title, subtitle, message, onCancel, onDiscard, onSave, saveLabel = 'Save and close' }) {
  return (
    <StudioModal
      title={title}
      subtitle={subtitle}
      onClose={onCancel}
      width="max-w-md"
      footer={
        <>
          <StudioButton variant="ghost" onClick={onCancel}>Cancel</StudioButton>
          <StudioButton variant="danger" onClick={onDiscard}>Discard</StudioButton>
          <StudioButton variant="primary" onClick={onSave}>
            <Save size={12} /> {saveLabel}
          </StudioButton>
        </>
      }
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-amber-500/25 bg-amber-500/10">
          <AlertTriangle size={13} className="text-amber-300" />
        </span>
        <p className="text-[12px] leading-relaxed text-studio-muted">{message}</p>
      </div>
    </StudioModal>
  );
}

function DeleteDialog({ title, message, detail, confirmLabel, busy = false, onCancel, onConfirm }) {
  return (
    <StudioModal
      title={title}
      subtitle={detail}
      onClose={onCancel}
      width="max-w-md"
      footer={
        <>
          <StudioButton variant="ghost" onClick={onCancel}>Cancel</StudioButton>
          <StudioButton variant="danger" onClick={onConfirm} disabled={busy}>
            <Trash2 size={12} /> {busy ? 'Deleting…' : confirmLabel}
          </StudioButton>
        </>
      }
    >
      <p className="text-[12px] leading-relaxed text-studio-muted">{message}</p>
    </StudioModal>
  );
}

/* ------------------------------------------------------------------ */
/* Root switch                                                        */
/* ------------------------------------------------------------------ */

export default function StudioDialogs({
  dialog,
  confirmState,
  projects,
  activeProjectId,
  files,
  onCancelDialog,
  onCancelConfirm,
  onCreateProject,
  onUpdateProject,
  onNewProject,
  onOpenProject,
  onImportProject,
  onImportFolder,
  onExportProject,
  onRequestDuplicateProject,
  onDuplicateProject,
  onRequestDeleteProject,
  onDeleteProject,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  onSaveAll,
  onSaveFile,
  onForceCloseFile,
  onCloseStudio,
}) {
  const [busyConfirm, setBusyConfirm] = useState(null);
  useEffect(() => setBusyConfirm(null), [confirmState]);

  return (
    <>
      {dialog?.kind === 'new-project' && (
        <ProjectFormDialog
          mode="create"
          initialTemplate={dialog.template}
          onCancel={onCancelDialog}
          onSubmit={onCreateProject}
        />
      )}

      {dialog?.kind === 'settings' && (
        <ProjectFormDialog
          mode="settings"
          project={dialog.project}
          onCancel={onCancelDialog}
          onSubmit={onUpdateProject}
        />
      )}

      {dialog?.kind === 'manage-projects' && (
        <ManageProjectsDialog
          projects={projects}
          activeProjectId={activeProjectId}
          onCancel={onCancelDialog}
          onNewProject={() => {
            onCancelDialog();
            onNewProject();
          }}
          onImportProject={() => {
            onCancelDialog();
            onImportProject();
          }}
          onImportFolder={() => {
            onCancelDialog();
            onImportFolder();
          }}
          onOpenProject={(id) => {
            onCancelDialog();
            onOpenProject(id);
          }}
          onDuplicateProject={(item) => {
            onCancelDialog();
            onRequestDuplicateProject(item);
          }}
          onExportProject={onExportProject}
          onDeleteProject={(item) => {
            onCancelDialog();
            onRequestDeleteProject(item);
          }}
        />
      )}

      {dialog?.kind === 'duplicate-project' && (
        <TextPromptDialog
          title="Duplicate project"
          subtitle={`Copies every file from "${dialog.project.name}"`}
          label="New project name"
          initialValue={`${dialog.project.name} (copy)`}
          submitLabel="Duplicate"
          onCancel={onCancelDialog}
          onSubmit={(name) => onDuplicateProject(dialog.project, name)}
        />
      )}

      {dialog?.kind === 'new-file' && (
        <TextPromptDialog
          title="New file"
          subtitle="Path is relative to the project root"
          label="File path"
          initialValue="src/"
          placeholder="src/components/Button.jsx"
          submitLabel="Create file"
          validate={(value) => {
            if (!value) return 'Enter a file path.';
            if (value.startsWith('/') || value.includes('..')) return 'Use a relative path inside the project.';
            if (files[value] !== undefined) return 'That file already exists.';
            return null;
          }}
          onCancel={onCancelDialog}
          onSubmit={async (path) => {
            await onCreateFile(path);
            onCancelDialog();
          }}
        />
      )}

      {dialog?.kind === 'new-folder' && (
        <TextPromptDialog
          title="New folder"
          subtitle="A hidden .keep marker keeps the empty folder in the tree"
          label="Folder path"
          initialValue="src/"
          placeholder="src/components"
          submitLabel="Create folder"
          validate={(value) => {
            if (!value) return 'Enter a folder name.';
            if (value.startsWith('/') || value.includes('..')) return 'Use a relative path inside the project.';
            return null;
          }}
          onCancel={onCancelDialog}
          onSubmit={async (folder) => {
            await onCreateFolder(folder);
            onCancelDialog();
          }}
        />
      )}

      {dialog?.kind === 'rename-file' && (
        <TextPromptDialog
          title="Rename file"
          subtitle={dialog.path}
          label="New path"
          initialValue={dialog.path}
          submitLabel="Rename"
          validate={(value) => {
            if (!value) return 'Enter a file path.';
            if (value.startsWith('/') || value.includes('..')) return 'Use a relative path inside the project.';
            return null;
          }}
          onCancel={onCancelDialog}
          onSubmit={async (path) => {
            await onRenameFile(dialog.path, path);
            onCancelDialog();
          }}
        />
      )}

      {dialog?.kind === 'close-studio' && (
        <UnsavedDialog
          title="Unsaved changes"
          subtitle={`${dialog.count} file${dialog.count === 1 ? '' : 's'} modified`}
          message="Save your changes before closing Web Studio? Unsaved edits are lost otherwise."
          onCancel={onCancelDialog}
          onDiscard={onCloseStudio}
          onSave={async () => {
            const savedOk = await onSaveAll();
            if (savedOk) onCloseStudio();
            else onCancelDialog();
          }}
        />
      )}

      {confirmState?.kind === 'close-dirty-file' && (
        <UnsavedDialog
          title="Unsaved changes"
          subtitle={confirmState.path}
          message="This file has unsaved edits. Save them before closing the tab?"
          onCancel={onCancelConfirm}
          onDiscard={() => {
            const path = confirmState.path;
            onCancelConfirm();
            onForceCloseFile(path);
          }}
          onSave={async () => {
            const path = confirmState.path;
            const savedOk = await onSaveFile(path);
            onCancelConfirm();
            if (savedOk) onForceCloseFile(path);
          }}
        />
      )}

      {confirmState?.kind === 'delete-file' && (
        <DeleteDialog
          title="Delete file"
          detail={confirmState.path}
          message={`Delete "${confirmState.path}"? This cannot be undone.`}
          confirmLabel="Delete file"
          busy={busyConfirm === 'delete-file'}
          onCancel={onCancelConfirm}
          onConfirm={async () => {
            setBusyConfirm('delete-file');
            try {
              await onDeleteFile(confirmState.path);
            } finally {
              onCancelConfirm();
            }
          }}
        />
      )}

      {confirmState?.kind === 'delete-project' && (
        <DeleteDialog
          title="Delete project"
          detail={confirmState.project.name}
          message={`Delete project "${confirmState.project.name}" and all of its files and build logs? This cannot be undone.`}
          confirmLabel="Delete project"
          busy={busyConfirm === 'delete-project'}
          onCancel={onCancelConfirm}
          onConfirm={async () => {
            setBusyConfirm('delete-project');
            try {
              await onDeleteProject(confirmState.project);
            } finally {
              onCancelConfirm();
            }
          }}
        />
      )}
    </>
  );
}
