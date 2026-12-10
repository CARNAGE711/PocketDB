/**
 * Web Studio visual primitives.
 *
 * Small, dependency-free atoms styled with the PocketDB Studio surface tiers.
 * Every control here is used by at least two studio panes, which keeps the
 * feature components focused on layout and behaviour.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';

export const cx = (...parts) => parts.filter(Boolean).join(' ');

/* ------------------------------------------------------------------ */
/* Buttons                                                            */
/* ------------------------------------------------------------------ */

const BUTTON_VARIANTS = {
  primary:
    'bg-studio-accent text-[#04120c] hover:bg-emerald-400 active:bg-emerald-500 font-medium',
  ghost:
    'bg-transparent text-studio-muted hover:bg-studio-hover hover:text-studio-text',
  subtle:
    'border border-studio-line bg-white/[0.03] text-studio-text hover:border-studio-lineStrong hover:bg-studio-hover',
  danger:
    'bg-rose-500/12 text-rose-300 border border-rose-500/30 hover:bg-rose-500/20',
};

export function StudioButton({ variant = 'subtle', className = '', children, ...props }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        BUTTON_VARIANTS[variant],
        className
      )}
    >
      {children}
    </button>
  );
}

export function IconButton({ className = '', active = false, children, ...props }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors',
        active
          ? 'bg-studio-accentSoft text-emerald-300'
          : 'text-studio-muted hover:bg-studio-hover hover:text-studio-text',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className
      )}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Segmented control                                                  */
/* ------------------------------------------------------------------ */

export function Segmented({ options, value, onChange, className = '' }) {
  return (
    <div
      className={cx(
        'flex items-center gap-0.5 rounded-md border border-studio-line bg-white/[0.02] p-0.5',
        className
      )}
    >
      {options.map((option) => {
        const Icon = option.icon;
        const active = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            title={option.title || option.label}
            aria-pressed={active}
            onClick={() => onChange(option.id)}
            className={cx(
              'inline-flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-[11px] transition-colors',
              active
                ? 'bg-studio-accentSoft text-emerald-200'
                : 'text-studio-muted hover:bg-studio-hover hover:text-studio-text'
            )}
          >
            {Icon && <Icon size={12} strokeWidth={1.9} />}
            <span className="hidden lg:inline">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Toggle                                                             */
/* ------------------------------------------------------------------ */

export function Toggle({ on, onToggle, label, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(on)}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={cx(
        'relative h-[18px] w-8 shrink-0 rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        on
          ? 'border-emerald-500/50 bg-emerald-500/80'
          : 'border-studio-lineStrong bg-white/[0.06]'
      )}
    >
      <span
        className={cx(
          'absolute top-[2px] h-[12px] w-[12px] rounded-full bg-white transition-all',
          on ? 'left-[15px]' : 'left-[2px]'
        )}
      />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Badges / keyboard hints                                            */
/* ------------------------------------------------------------------ */

export function CountBadge({ children, tone = 'muted' }) {
  const styles = {
    muted: 'bg-white/[0.06] text-studio-muted',
    accent: 'bg-studio-accentSoft text-emerald-300',
    danger: 'bg-rose-500/12 text-rose-300',
    warning: 'bg-amber-500/12 text-amber-300',
  };
  return (
    <span
      className={cx(
        'inline-flex h-[16px] min-w-[16px] items-center justify-center rounded px-1 font-mono text-[10px] leading-none',
        styles[tone]
      )}
    >
      {children}
    </span>
  );
}

export function Kbd({ children, className = '' }) {
  return (
    <kbd
      className={cx(
        'rounded border border-studio-line bg-white/[0.04] px-1 py-0.5 font-mono text-[10px] leading-none text-studio-faint',
        className
      )}
    >
      {children}
    </kbd>
  );
}

export function Dot({ tone = 'muted', pulse = false }) {
  const toneClass = {
    accent: 'bg-emerald-400',
    warning: 'bg-amber-400',
    danger: 'bg-rose-400',
    muted: 'bg-slate-500',
  }[tone];
  return (
    <span className={cx('inline-block h-1.5 w-1.5 shrink-0 rounded-full', toneClass, pulse && 'animate-pulse')} />
  );
}

/* ------------------------------------------------------------------ */
/* Popover                                                            */
/* ------------------------------------------------------------------ */

/**
 * Render-prop popover. `trigger({ open, toggle })` returns the button and
 * `children(close)` returns the anchored panel.
 */
export function Popover({ trigger, children, align = 'left', width = 'w-64', className = '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={cx('relative', className)}>
      {trigger({ open, toggle: () => setOpen((value) => !value) })}
      {open && (
        <div
          className={cx(
            'absolute z-40 mt-1.5 overflow-hidden rounded-lg border border-studio-line bg-studio-elevated shadow-2xl shadow-black/40',
            width,
            align === 'right' ? 'right-0' : 'left-0'
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon: Icon, label, hint, detail, danger = false, active = false, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] transition-colors',
        danger
          ? 'text-rose-300 hover:bg-rose-500/10'
          : active
            ? 'bg-studio-accentSoft text-emerald-200'
            : 'text-studio-text hover:bg-studio-hover'
      )}
    >
      {Icon && <Icon size={13} strokeWidth={1.9} className={cx('shrink-0', danger ? 'text-rose-400' : 'text-studio-muted')} />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail && <span className="shrink-0 font-mono text-[10px] text-studio-faint">{detail}</span>}
      {hint && <span className="shrink-0 text-[10px] text-studio-faint">{hint}</span>}
      {active && <Check size={12} className="shrink-0 text-emerald-400" />}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Modal                                                              */
/* ------------------------------------------------------------------ */

export function StudioModal({ title, subtitle, onClose, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-6 backdrop-blur-[2px]"
      onMouseDown={onClose}
    >
      <div
        className={cx('flex max-h-[86vh] w-full flex-col overflow-hidden rounded-xl border border-studio-line bg-studio-elevated', width)}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-studio-line px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-[13px] font-medium text-slate-100">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[11px] text-studio-faint">{subtitle}</p>}
          </div>
          <IconButton aria-label="Close dialog" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-studio-line px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.08em] text-studio-faint">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10px] leading-relaxed text-studio-faint">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'w-full rounded-md border border-studio-line bg-studio-canvas px-3 py-2 text-[13px] text-studio-text outline-none transition-colors placeholder:text-studio-faint focus:border-emerald-500/50';
