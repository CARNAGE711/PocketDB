/**
 * WelcomePane — first-run and empty-workspace state.
 * Calm, typography-led onboarding with direct template entry points.
 */
import {
  ArrowRight, Database, FileCode2, FolderOpen, Layers, Plus, ShieldCheck,
  Sparkles, Upload,
} from 'lucide-react';
import { TEMPLATES } from './helpers.js';
import { StudioButton } from './primitives.jsx';

const TEMPLATE_ICONS = {
  blank: FileCode2,
  dashboard: Database,
  playground: Sparkles,
};

export default function WelcomePane({
  projects,
  onNewProject,
  onUseTemplate,
  onImportProject,
  onImportFolder,
  onManageProjects,
}) {
  return (
    <div className="flex min-h-0 flex-1 justify-center overflow-y-auto bg-studio-canvas px-8 py-10">
      <div className="w-full max-w-2xl">
        <div className="mb-1.5 flex items-center gap-1.5 text-[9.5px] font-medium uppercase tracking-[0.18em] text-emerald-400/80">
          <ShieldCheck size={11} />
          PocketDB Web Studio
        </div>

        <h1 className="text-[26px] font-medium leading-tight tracking-[-0.02em] text-slate-100">
          Build React apps, fully offline.
        </h1>
        <p className="mt-2 max-w-lg text-[12px] leading-relaxed text-studio-muted">
          Your files live in PocketDB. esbuild compiles them on this machine, and the
          sandboxed preview reads real database records through{' '}
          <span className="font-mono text-[11px] text-emerald-300/90">window.pocketdb</span>.
          Open an existing React folder to compile against its local{' '}
          <span className="font-mono text-[11px] text-emerald-300/90">node_modules</span> and run
          npm scripts in the integrated terminal.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <StudioButton variant="primary" className="h-9 px-4 text-[12px]" onClick={onNewProject}>
            <Plus size={14} /> New web project
          </StudioButton>
          <StudioButton variant="subtle" className="h-9 px-3" onClick={onImportFolder}>
            <FolderOpen size={13} /> Open React folder
          </StudioButton>
          <StudioButton variant="ghost" className="h-9 px-3" onClick={onImportProject}>
            <Upload size={13} /> Import JSON
          </StudioButton>
          {projects.length > 0 && (
            <StudioButton variant="ghost" className="h-9 px-3" onClick={onManageProjects}>
              <FolderOpen size={13} /> Open existing
              <span className="ml-1 rounded bg-white/[0.06] px-1 font-mono text-[9px] text-studio-faint">
                {projects.length}
              </span>
            </StudioButton>
          )}
        </div>

        <div className="mt-8">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-[9.5px] font-medium uppercase tracking-[0.14em] text-studio-faint">
              Starter templates
            </span>
            <span className="h-px flex-1 bg-studio-line" />
          </div>

          <div className="grid gap-1.5 sm:grid-cols-3">
            {TEMPLATES.map((template) => {
              const Icon = TEMPLATE_ICONS[template.id] || Layers;
              return (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => onUseTemplate(template.id)}
                  className="group flex flex-col rounded-lg border border-studio-line bg-studio-pane p-3 text-left transition-colors hover:border-studio-lineStrong hover:bg-studio-elevated"
                >
                  <span className="mb-3 flex h-7 w-7 items-center justify-center rounded-md border border-emerald-500/20 bg-emerald-500/[0.08]">
                    <Icon size={13} className="text-emerald-300" />
                  </span>
                  <span className="text-[12px] text-slate-200">{template.label}</span>
                  <span className="mt-1 flex-1 text-[10px] leading-relaxed text-studio-faint">
                    {template.hint}
                  </span>
                  <span className="mt-3 flex items-center gap-1 text-[10px] text-studio-faint transition-colors group-hover:text-emerald-300">
                    Use template <ArrowRight size={10} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-8 grid gap-x-6 gap-y-1.5 border-t border-studio-line pt-4 text-[10px] text-studio-faint sm:grid-cols-2">
          <span>Save file <kbd className="ml-1 font-mono text-studio-muted">Ctrl+S</kbd></span>
          <span>Run build <kbd className="ml-1 font-mono text-studio-muted">Ctrl+Enter</kbd></span>
          <span>Quick open <kbd className="ml-1 font-mono text-studio-muted">Ctrl+P</kbd></span>
          <span>Command palette <kbd className="ml-1 font-mono text-studio-muted">Ctrl+K</kbd></span>
        </div>
      </div>
    </div>
  );
}
