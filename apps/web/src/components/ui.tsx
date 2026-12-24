import { Loader2, ShieldAlert, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from 'react';
import type { ApiErrorBody } from '@/lib/http';

const BUTTONS = {
  primary: 'bg-tandoor text-white hover:bg-tandoor-deep border-transparent',
  secondary: 'bg-white text-ink border-line-strong hover:border-walnut',
  quiet: 'bg-transparent text-walnut border-transparent hover:bg-husk hover:text-ink',
  danger: 'bg-white text-chili border-chili/40 hover:bg-chili-wash',
};
const SIZES = {
  sm: 'h-9 px-3 text-sm rounded-md',
  md: 'min-h-11 px-4 py-1.5 text-[15px] rounded-lg',
  lg: 'min-h-14 px-5 py-2 text-lg rounded-xl',
};

export const buttonClass = (
  variant: keyof typeof BUTTONS = 'primary',
  size: keyof typeof SIZES = 'md',
): string =>
  `inline-flex shrink-0 items-center justify-center gap-2 border font-semibold transition-colors disabled:opacity-50 ${BUTTONS[variant]} ${SIZES[size]}`;

export function Button({
  variant,
  size,
  busy,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof BUTTONS;
  size?: keyof typeof SIZES;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={`${buttonClass(variant, size)} ${className}`}
    >
      {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

const TONES = {
  plain: 'bg-husk text-walnut',
  green: 'bg-cardamom-wash text-cardamom',
  amber: 'bg-saffron-wash text-saffron-ink',
  red: 'bg-chili-wash text-chili',
  orange: 'bg-tandoor-wash text-tandoor-deep',
};
export type Tone = keyof typeof TONES;

export const Badge = ({ tone = 'plain', children, title }: { tone?: Tone; children: ReactNode; title?: string }) => (
  <span
    title={title}
    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
  >
    {children}
  </span>
);

/** Dish ids, tokens and guard codes. */
export const Code = ({ children }: { children: ReactNode }) => (
  <code className="font-mono text-[0.8em] text-walnut">{children}</code>
);

/** The mark printed on Indian food packets: a dot for veg, a triangle for non-veg. */
export function DietMark({ vegType, jain }: { vegType: string; jain?: boolean }) {
  const [color, label] =
    vegType === 'veg'
      ? ['#2D6A4F', jain ? 'Veg, Jain-friendly' : 'Veg']
      : vegType === 'egg'
        ? ['#D98A1F', 'Contains egg']
        : ['#8F2D1B', 'Non-veg'];
  return (
    <span className="inline-flex shrink-0 items-center gap-1" title={label}>
      <svg viewBox="0 0 16 16" className="size-4" role="img" aria-label={label}>
        <rect x="1" y="1" width="14" height="14" rx="1.5" fill="white" stroke={color} strokeWidth="1.75" />
        {vegType === 'nonveg' ? (
          <path d="M8 4.2 12 11.4H4z" fill={color} />
        ) : (
          <circle cx="8" cy="8" r="3.4" fill={color} />
        )}
      </svg>
      {jain && <span className="text-xs font-medium text-cardamom">Jain</span>}
    </span>
  );
}

const NOTICE_ICON = { green: ShieldCheck, amber: TriangleAlert, red: ShieldAlert };

export function Notice({
  tone,
  code,
  title,
  children,
  action,
}: {
  tone: keyof typeof NOTICE_ICON;
  code?: string;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon = NOTICE_ICON[tone];
  return (
    <div className={`flex gap-2.5 rounded-lg px-3 py-2.5 text-sm ${TONES[tone]}`}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="text-ink">{children}</div>}
        {code && <p className="font-mono text-xs break-all">{code}</p>}
        {action}
      </div>
    </div>
  );
}

export const Problem = ({ error, action }: { error: ApiErrorBody; action?: ReactNode }) => (
  <div role="alert">
    <Notice tone="red" code={error.code} action={action}>
      <p>{error.message}</p>
      {error.remediation && <p className="text-walnut">{error.remediation}</p>}
    </Notice>
  </div>
);

export const inputClass =
  'h-11 w-full rounded-lg border border-field bg-white px-3 text-[15px] placeholder:text-walnut focus:border-tandoor';

export function Field({
  label,
  hint,
  className = '',
  ...rest
}: ComponentProps<'input'> & { label: string; hint?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <input {...rest} className={inputClass} />
      {hint && <span className="mt-1 block text-xs text-walnut">{hint}</span>}
    </label>
  );
}

export function Select({
  label,
  children,
  className = '',
  ...rest
}: ComponentProps<'select'> & { label: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <select {...rest} className={inputClass}>
        {children}
      </select>
    </label>
  );
}

export const Loading = ({ label = 'Loading' }: { label?: string }) => (
  <p role="status" className="flex items-center gap-2 py-10 text-walnut">
    <Loader2 aria-hidden className="size-4 animate-spin" />
    {label}
  </p>
);

export const Page = ({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) => (
  <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl px-4 pt-8 pb-20 sm:px-6">
    <h1 className="font-display text-3xl font-bold sm:text-4xl">{title}</h1>
    {intro && <p className="mt-2 max-w-2xl text-walnut">{intro}</p>}
    <div className="mt-6">{children}</div>
  </main>
);
