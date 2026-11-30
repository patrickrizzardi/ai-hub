import type { ComponentProps, ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';
import { fieldSurface } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

/* The panel's small form controls: the mockup's `.inp` field, native select and boxed form. */

const inputBase =
  'w-full border-0 px-[9px] py-[7px] text-label leading-normal text-fg outline-none placeholder:text-placeholder';

export const TextField = ({ className, ...rest }: ComponentProps<'input'>): ReactElement => (
  <input
    type="text"
    autoComplete="off"
    className={cx(fieldSurface, inputBase, className)}
    {...rest}
  />
);

export const AreaField = ({ className, ...rest }: ComponentProps<'textarea'>): ReactElement => (
  <textarea
    className={cx(fieldSurface, inputBase, 'min-h-16 resize-y leading-[1.5]', className)}
    {...rest}
  />
);

/** A native select with the hub's field look; the chevron is drawn over it. */
export const SelectField = ({
  className,
  children,
  ...rest
}: ComponentProps<'select'>): ReactElement => (
  <span className="relative block min-w-0 flex-1">
    <select className={cx(fieldSurface, inputBase, 'appearance-none pr-6', className)} {...rest}>
      {children}
    </select>
    <Icon
      name="chevron"
      size={12}
      className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rotate-90 text-faint"
    />
  </span>
);

/** A field with its label above it, as the mockup's boxed forms set them. */
export const LabelledField = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <label className="grid gap-[5px] text-meta leading-[1.4] text-faint">
    {label}
    {children}
  </label>
);

/** The raised box a move or a trigger asks its questions in. */
export const FormBox = ({
  heading,
  children,
}: {
  readonly heading: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-2.5 rounded-control bg-surface-2 p-3 ring-1 ring-line-strong ring-inset">
    <h4 className="m-0 flex items-center gap-2 text-ui leading-[1.4] font-semibold">{heading}</h4>
    {children}
  </div>
);

/** The row of buttons at a form's foot, with a hint at the left. */
export const FormActions = ({
  hint,
  children,
}: {
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="flex items-center justify-end gap-2">
    {hint === undefined ? null : (
      <span className="mr-auto text-meta leading-[1.4] text-faint">{hint}</span>
    )}
    {children}
  </div>
);

type Tone = 'crit' | 'warn';

const tones: Record<Tone, { box: string; icon: string }> = {
  crit: {
    box: 'bg-crit-soft shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-crit)_40%,transparent)]',
    icon: 'text-crit',
  },
  warn: {
    box: 'bg-warn-soft shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-warn)_40%,transparent)]',
    icon: 'text-warn',
  },
};

/** A refusal (red) or a heads-up (amber) with an icon, its sentence and the actions that answer it. */
export const Alert = ({
  tone,
  icon,
  children,
  actions,
}: {
  readonly tone: Tone;
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}): ReactElement => (
  <div
    role="alert"
    className={cx(
      'grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-[9px] gap-y-1 rounded-control px-3 py-2.5 text-label leading-[1.4]',
      tones[tone].box,
    )}
  >
    <span className={cx('mt-px', tones[tone].icon)}>{icon}</span>
    <span>{children}</span>
    {actions === undefined ? null : (
      <div className="col-start-2 mt-1 flex flex-wrap gap-2">{actions}</div>
    )}
  </div>
);
