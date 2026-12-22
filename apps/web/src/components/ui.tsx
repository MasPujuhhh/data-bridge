import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { X } from 'lucide-react';

export function cn(...inputs: (string | undefined | null | false)[]) {
  return twMerge(clsx(inputs));
}

export function Panel({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div
      className={cn('rounded-lg border border-[#2a323d] bg-[#161b22]', className)}
      {...props}
    >
      {children}
    </div>
  );
}

type BadgeVariant = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'postgres' | 'mysql';

const BADGE_STYLES: Record<BadgeVariant, string> = {
  neutral: 'border-[#303845] bg-[#1f2630] text-[#c9d1d9]',
  success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  warning: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  danger: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  info: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
  postgres: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  mysql: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
};

export function Badge({
  variant = 'neutral',
  className,
  children,
}: {
  variant?: BadgeVariant;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium leading-tight',
        BADGE_STYLES[variant],
        className,
      )}
    >
      {children}
    </span>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';
type ButtonSize = 'xs' | 'sm' | 'md';

const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary:
    'bg-blue-600 text-white hover:bg-blue-500 border border-blue-500/60 disabled:bg-blue-950 disabled:text-slate-500 disabled:border-slate-800',
  secondary:
    'border border-[#303845] bg-[#21262d] text-[#e6edf3] hover:bg-[#2a323d] disabled:opacity-45',
  success:
    'bg-emerald-600 text-white hover:bg-emerald-500 border border-emerald-500/60 disabled:opacity-45',
  danger:
    'border border-rose-500/40 bg-rose-600/90 text-white hover:bg-rose-500 disabled:opacity-45',
  ghost:
    'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3] disabled:opacity-40',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'px-2 py-1 text-xs rounded',
  sm: 'px-2.5 py-1.5 text-xs rounded-md',
  md: 'px-3.5 py-2 text-sm rounded-md',
};

export function Button({
  variant = 'secondary',
  size = 'sm',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return (
    <button
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-1.5 font-medium transition disabled:cursor-not-allowed',
        BUTTON_STYLES[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...props}
    />
  );
}

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full rounded-md border border-[#303845] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder-[#6e7681] outline-none transition focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'w-full rounded-md border border-[#303845] bg-[#0d1117] px-2.5 py-1.5 text-sm text-[#e6edf3] outline-none transition focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40 disabled:opacity-50',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function FieldLabel({
  children,
  hint,
}: {
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="mb-1 flex items-center justify-between">
      <label className="text-xs font-medium text-[#c9d1d9]">{children}</label>
      {hint && <span className="text-[11px] text-[#6e7681]">{hint}</span>}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = 'max-w-xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div
        className={cn(
          'flex max-h-[90vh] w-full flex-col overflow-hidden rounded-lg border border-[#303845] bg-[#161b22] shadow-2xl',
          maxWidth,
        )}
      >
        <div className="flex items-start justify-between border-b border-[#2a323d] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#e6edf3]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#8b949e]">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4">{children}</div>

        {footer && (
          <div className="flex items-center justify-between gap-2 border-t border-[#2a323d] bg-[#0d1117]/60 px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
