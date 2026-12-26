import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode, RefObject } from 'react';
import { createContext, useContext, useRef } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';

interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  /** One line under the title; also the dialog's accessible description. */
  readonly description?: string;
  readonly children: ReactNode;
  /** The action row at the foot, right-aligned (Cancel, Save). */
  readonly footer?: ReactNode;
  /** A line under the action row, such as the reason the server refused what the buttons did. */
  readonly notice?: ReactNode;
  /**
   * A result line under the notice (saved, a lookup's answer, a wait's progress), in one polite live
   * region the foot holds for as long as the dialog is open, so a screen reader reads each new line:
   * a region inserted with its text already in it is often not read at all. Pass null while there
   * is no line, which keeps the region; a dialog that leaves this out has no region.
   */
  readonly status?: ReactNode;
  /**
   * `large` is a reading surface: a tall window of up to 1040px that fills the screen at phone
   * width. Its children lay themselves out and scroll themselves, edge to edge under the header.
   */
  readonly size?: 'default' | 'narrow' | 'large';
  readonly tallForm?: boolean;
  /**
   * A confirm for something that cannot be undone: it is announced as an alert dialog, so a screen
   * reader reads it at once. Pair it with `focusOn` the safe button.
   */
  readonly alert?: boolean;
  /** Buttons in the header, left of Close (Copy all). */
  readonly actions?: ReactNode;
  /**
   * While true the dialog cannot be closed: Close is disabled, and Escape and a click on the scrim
   * do nothing. For a request whose answer the dialog has to stay open for, such as a create.
   */
  readonly busy?: boolean;
  /**
   * A form: it opens with focus on its first field instead of on Close, so typing starts at once.
   * That is the first text field or radio group that is shown and enabled, never a select. A
   * confirm leaves this off and opens on its safe default.
   */
  readonly focusFirstField?: boolean;
  /**
   * The control to open on, found in the dialog's body (the variable a row was clicked for); when
   * it finds none, `focusFirstField` or the default applies.
   */
  readonly focusOn?: ((body: HTMLElement) => HTMLElement | null) | undefined;
}

// The controls a form can open on, in the order they appear: a field typed into, or the chosen
// option of a radio group (the arrow keys move it, a letter does not). A select is never one: a
// Radix select picks the option a typed letter starts, so a name typed into a dialog that opened on
// its Project select would move the secret to another project.
const FIELD = [
  `input${['[type=hidden]', '[type=checkbox]', '[type=radio]', '[type=button]', '[type=submit]', '[type=reset]', '[type=file]', '[readonly]', '[disabled]'].map((skip) => `:not(${skip})`).join('')}`,
  'textarea:not([readonly]):not([disabled])',
  '[role=radio][tabindex="0"]:not([disabled])',
].join(', ');

/** The first field in `root` that is shown and takes focus, focused; null when none does. */
const focusFirst = (root: HTMLElement): HTMLElement | null => {
  for (const field of root.querySelectorAll<HTMLElement>(FIELD)) {
    if (field.closest('[hidden], [inert], [aria-hidden="true"]') === null) {
      field.focus();
      if (document.activeElement === field) {
        return field;
      }
    }
  }
  return null;
};

/**
 * Where a dialog returns focus when what opened it is gone, or never held focus: a parent that
 * swaps one dialog for another in the same place (Add, then Import) records the first opener here,
 * so the second returns to it. Absent, a dialog falls back to the page's landing target.
 */
export const FocusReturnContext = createContext<RefObject<HTMLElement | null> | null>(null);

/** A page marks its heading or list with `data-focus-landing` and `tabIndex={-1}` to be that target. */
const landingTarget = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-focus-landing]');

const tallFrame = cx(
  'max-h-[calc(100dvh-48px)]!',
  'max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none! max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none',
  'max-sm:[&_button]:min-h-11 max-sm:[&_input:not([type=checkbox]):not([type=radio])]:min-h-11',
);

const frames = {
  default:
    'max-h-[80%] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 top-1/2 left-1/2',
  narrow:
    'max-h-[80%] w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 top-1/2 left-1/2',
  large: cx(
    'top-1/2 left-1/2 h-[min(88dvh,920px)] w-[min(1040px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden',
    'max-[760px]:top-0 max-[760px]:left-0 max-[760px]:h-dvh max-[760px]:w-full max-[760px]:translate-x-0 max-[760px]:translate-y-0 max-[760px]:rounded-none',
  ),
} as const;

/**
 * A modal over a scrim. Focus is trapped and returns to what opened it; Escape and a click on the
 * scrim close it, unless it is `busy`.
 */
export const Dialog = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  notice,
  status,
  size = 'default',
  tallForm = false,
  alert = false,
  actions,
  busy = false,
  focusFirstField = false,
  focusOn,
}: DialogProps): ReactElement => {
  const large = size === 'large';
  // A dialog opened by state has no Radix trigger to hand focus back to, so what held focus when
  // it opened is remembered here.
  const opener = useRef<HTMLElement | null>(null);
  const parentOpener = useContext(FocusReturnContext);
  const body = useRef<HTMLDivElement>(null);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-20 bg-scrim" />
        <RadixDialog.Content
          {...(alert ? { role: 'alertdialog' } : {})}
          {...(description === undefined ? { 'aria-describedby': undefined } : {})}
          onEscapeKeyDown={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
          onOpenAutoFocus={(event) => {
            const active = document.activeElement;
            // the page body holds focus when the opener was removed as the dialog opened
            opener.current =
              active instanceof HTMLElement && active !== document.body ? active : null;
            const root = body.current;
            if (root === null) {
              return;
            }
            const asked = focusOn?.(root) ?? null;
            asked?.focus();
            let field = asked !== null && document.activeElement === asked ? asked : null;
            if (field === null && focusFirstField) {
              field = focusFirst(root);
            }
            // only a field that took focus keeps Radix from focusing the dialog itself
            if (field !== null) {
              event.preventDefault();
              field.scrollIntoView({ block: 'nearest' });
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // what opened it, else what opened the dialog it replaced, else the page's landing
            // target: focus never drops to the document because a row or card went away
            const target = [opener.current, parentOpener?.current ?? null].find(
              (candidate) => candidate?.isConnected === true,
            );
            (target ?? landingTarget())?.focus();
          }}
          className={cx(
            'fixed z-[21] flex flex-col rounded-control bg-surface-2 ring-1 ring-line',
            frames[size],
            tallForm && tallFrame,
          )}
        >
          <div
            className={cx(
              'flex flex-none items-start justify-between gap-3 px-[18px] pt-4 pb-3',
              large && 'max-[760px]:px-3.5 max-[760px]:pt-3.5 max-[760px]:pb-2.5',
            )}
          >
            <div className="grid gap-1">
              <RadixDialog.Title className="m-0 text-body leading-[1.3] font-semibold">
                {title}
              </RadixDialog.Title>
              {description === undefined ? null : (
                <RadixDialog.Description className="m-0 text-ui leading-[1.4] text-dim">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
            <div className="flex flex-none items-center gap-1.5">
              {actions}
              <RadixDialog.Close
                aria-label="Close"
                disabled={busy}
                className={cx(
                  'grid size-[30px] flex-none place-items-center rounded-control text-dim hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40',
                  tallForm && 'max-sm:min-w-11',
                )}
              >
                <Icon name="close" size={16} />
              </RadixDialog.Close>
            </div>
          </div>
          <div
            ref={body}
            className={
              large
                ? 'flex min-h-0 flex-1 flex-col'
                : cx(
                    'grid gap-3 overflow-auto px-[18px] pb-3.5',
                    tallForm && 'max-sm:min-h-0 max-sm:flex-1 max-sm:content-start',
                  )
            }
          >
            {children}
          </div>
          {footer === undefined ? null : (
            // on a phone every button in the action row is a 44px touch target, whatever wraps it
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-[18px] py-3 max-sm:[&_button]:min-h-11 max-sm:[&_button]:text-ui">
              {footer}
            </div>
          )}
          {notice === undefined ? null : <div className="px-[18px] pb-3.5">{notice}</div>}
          {status === undefined ? null : (
            <div role="status" className="px-[18px] pb-3.5 empty:p-0">
              {status}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
};
