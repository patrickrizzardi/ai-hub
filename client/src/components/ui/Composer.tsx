import type { ClipboardEvent, ComponentProps, KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Icon } from './Icon';
import { Kbd } from './Kbd';
import { TextArea } from './TextArea';
import { fieldSurface } from './TextInput';
import { Tooltip } from './Tooltip';

interface ComposerProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Called with Send, or Ctrl+Enter (Cmd+Enter on a Mac), when there is something to send. */
  readonly onSend: () => void;
  /** Names the box for screen readers: "Message conductor". */
  readonly label: string;
  readonly placeholder?: string;
  /** Chips beside the controls saying who this reaches and how: the agent, model, effort, project. */
  readonly chips?: ReactNode;
  /** Shows "Stop turn" while the agent is mid-turn; called when it is pressed. */
  readonly onStop?: () => void;
  /** The label of the stop button; "Stop turn" unless the box belongs to a pane's agent ("Stop"). */
  readonly stopLabel?: string;
  /** Buttons before Stop, such as the agent pane's Pause. */
  readonly actions?: ReactNode;
  /**
   * `page` is the centred box under a transcript; `pane` fills the foot of the agent pane's narrow
   * column, under a hairline, with small buttons; `panel` fills the column it is put in, with no
   * margin of its own, for a form (the start panel's first message). `phone` is the bar pinned
   * under a phone's chat: paperclip, text and Send only, the text growing to 40% of the view.
   */
  readonly variant?: 'page' | 'pane' | 'panel' | 'phone';
  /** The send button's words when it does more than send: "Start session". */
  readonly sendLabel?: string;
  /** The verb in the key hint, "Ctrl+Enter send"; follows `sendLabel`: "start". */
  readonly hintVerb?: string;
  /** What the send button does, shown on hover and focus. */
  readonly sendTip?: string;
  /**
   * Hands the gate to the caller: a reason the message cannot go yet, or null when it can. While
   * it is a reason the button stays focusable (aria-disabled) so its tooltip can say what is
   * missing. Left out, the box gates itself on an empty message and the button is plainly disabled.
   */
  readonly blockedReason?: string | null;
  /**
   * Takes images and files: a paperclip before the chips opens the file picker, and files pasted
   * into the box come here too. `accept` is the types the picker offers.
   */
  readonly attach?: {
    readonly onFiles: (files: ReadonlyArray<File>) => void;
    readonly accept: string;
  };
  /** What waits to go with the message, drawn inside the box above the text (the attachment chips). */
  readonly attachments?: ReactNode;
  /** Something besides text will go, so an empty box can still be sent (images or files alone). */
  readonly hasAttachments?: boolean;
  /**
   * Files are being dragged over the conversation: the box becomes the drop target, saying this
   * on its first line and `dropDetail` under it. Null or absent when nothing is dragged.
   */
  readonly dropping?: string | null;
  readonly dropDetail?: string;
}

/** The box's own layout: the page's centred column, the pane's foot, or the column a form is in. */
const boxLayouts = {
  page: '@container mx-auto grid w-full max-w-[760px] flex-none gap-2 px-4 pt-1.5 pb-4',
  pane: 'grid w-full flex-none gap-2 border-t border-line px-3 pt-2.5 pb-3',
  panel: '@container grid w-full gap-2',
  phone:
    'flex w-full flex-none flex-col gap-1 border-t border-line-solid bg-rail px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]',
} as const;

const onMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The paperclip, and the file picker it opens. */
const AttachButton = ({
  attach,
  className,
}: {
  readonly attach: NonNullable<ComposerProps['attach']>;
  readonly className?: string;
}): ReactElement => {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={picker}
        type="file"
        accept={attach.accept}
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          attach.onFiles([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label="Attach files"
        title="Attach files"
        // 40 px touch target when the conversation pane is phone-width, as the mockup draws it
        className={cx('@max-[620px]/pane:size-10', className)}
        onClick={() => picker.current?.click()}
      >
        <Icon name="clip" size={16} />
      </Button>
    </>
  );
};

/** The box while files are dragged over the conversation: where they will go. */
const DropTarget = ({
  title,
  detail,
}: {
  readonly title: string;
  readonly detail: string | undefined;
}): ReactElement => (
  <div className="pointer-events-none absolute inset-0 z-[2] grid place-content-center place-items-center gap-1 rounded-control border-[1.5px] border-dashed border-acc bg-drop p-2 text-center">
    <b className="flex items-center gap-2 text-[13.5px] font-semibold text-acc">
      <Icon name="clip" size={16} />
      {title}
    </b>
    {detail === undefined ? null : <span className="text-small text-dim">{detail}</span>}
  </div>
);

/** The keys that send, and what else the box takes. */
const KeyHint = ({
  variant,
  takesFiles,
  verb,
}: {
  readonly variant: 'page' | 'pane' | 'panel';
  readonly takesFiles: boolean;
  readonly verb: string;
}): ReactElement => (
  <span
    className={cx(
      // text-dim, not text-faint (3.14:1 on the rail; the hint is normal text and needs 4.5:1)
      'flex items-center gap-1 text-small leading-none whitespace-nowrap text-dim',
      // the form's bar has room, so its hint stays; the others need the room for their buttons
      variant !== 'panel' && 'max-sm:hidden',
      // beside four chips, Stop and Send the hint needs a box wider than the centre column
      variant === 'page' && '@max-[700px]:hidden',
    )}
  >
    {takesFiles ? (
      'Paste or drop files ·'
    ) : (
      <>
        <Kbd>Enter</Kbd> new line ·
      </>
    )}{' '}
    <Kbd>{onMac() ? 'Cmd' : 'Ctrl'}</Kbd>+<Kbd>Enter</Kbd> {verb}
  </span>
);

// the approved mockup draws Send held or empty as a grey fill with a dim label, not the accent at
// 40% (dim on surface-3 is 5.09:1); the `!` beats the button's own disabled opacity and hover
const DISABLED_SEND_LOOK =
  'disabled:bg-surface-3! disabled:text-dim! disabled:opacity-100! disabled:hover:bg-surface-3! aria-disabled:bg-surface-3! aria-disabled:text-dim! aria-disabled:opacity-100! aria-disabled:hover:bg-surface-3!';

/** Send: plainly disabled while there is nothing to send, or held with its reason as the tip. */
const SendButton = ({
  size,
  label,
  blocked,
  gated,
  tip,
  touchTall,
  className,
  onSend,
}: {
  readonly size: 'sm' | 'md';
  readonly label: string;
  readonly blocked: boolean;
  /** The caller gates it: blocked keeps it focusable (aria-disabled) so the tip can say why. */
  readonly gated: boolean;
  readonly tip: string | undefined;
  /** Grows to a 40 px touch target when the conversation pane is phone-width. */
  readonly touchTall: boolean;
  readonly className?: string;
  readonly onSend: () => void;
}): ReactElement => {
  const button = (
    <Button
      size={size}
      disabled={!gated && blocked}
      onClick={() => {
        if (!blocked) {
          onSend();
        }
      }}
      {...(gated && blocked ? { 'aria-disabled': true } : {})}
      className={cx(
        blocked && DISABLED_SEND_LOOK,
        touchTall && '@max-[620px]/pane:h-10 @max-[620px]/pane:px-3.5',
        className,
      )}
    >
      {label}
    </Button>
  );
  return tip === undefined ? button : <Tooltip content={tip}>{button}</Tooltip>;
};

const GrowingBox = (props: ComponentProps<'textarea'>): ReactElement => {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = box.current;
    if (field === null) {
      return;
    }
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight + 2, window.innerHeight * 0.4)}px`;
  }, [props.value]);
  return (
    <textarea
      ref={box}
      rows={1}
      {...props}
      className={cx(
        fieldSurface,
        'min-h-11 min-w-0 flex-1 resize-none border-0 px-3 py-2.5 font-sans text-[16px] leading-[1.4] outline-none placeholder:text-placeholder',
      )}
    />
  );
};

const tipOf = (
  blockedReason: string | null | undefined,
  sendTip: string | undefined,
): string | undefined => (typeof blockedReason === 'string' ? blockedReason : sendTip);

const PhoneBar = ({
  label,
  placeholder,
  value,
  onValueChange,
  onKeyDown,
  onPaste,
  attach,
  attachments,
  send,
}: {
  readonly label: string;
  readonly placeholder: string | undefined;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  readonly attach: ComposerProps['attach'];
  readonly attachments: ReactNode;
  readonly send: ReactNode;
}): ReactElement => (
  <div className={boxLayouts.phone}>
    {attachments}
    <div className="flex items-end gap-1">
      {attach === undefined ? null : <AttachButton attach={attach} className="size-11" />}
      <GrowingBox
        aria-label={label}
        {...(placeholder === undefined ? {} : { placeholder })}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {send}
    </div>
  </div>
);

/**
 * The message box under a transcript. Enter adds a new line, so a half-written message is never
 * sent by accident; Ctrl+Enter (Cmd+Enter on a Mac) or Send sends it. The box grows from a grip on
 * its top edge: drag up, or focus the grip and press the arrow keys.
 */
export const Composer = ({
  value,
  onValueChange,
  onSend,
  label,
  placeholder,
  chips,
  onStop,
  stopLabel = 'Stop turn',
  actions,
  variant = 'page',
  sendLabel = 'Send',
  hintVerb = 'send',
  sendTip,
  blockedReason,
  attach,
  attachments,
  hasAttachments = false,
  dropping = null,
  dropDetail,
}: ComposerProps): ReactElement => {
  const pane = variant === 'pane';
  const size = pane ? 'sm' : 'md';
  const buttons = (
    <>
      {actions}
      {onStop === undefined ? null : (
        <Button variant="danger" size={size} onClick={onStop}>
          {stopLabel}
        </Button>
      )}
    </>
  );
  const gated = blockedReason !== undefined;
  const blocked = gated ? blockedReason !== null : value.trim() === '' && !hasAttachments;
  const sendTipOf = tipOf(blockedReason, sendTip);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter that confirms an input-method candidate is not a send
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!blocked) {
        onSend();
      }
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = [...event.clipboardData.files];
    if (attach !== undefined && files.length > 0) {
      event.preventDefault();
      attach.onFiles(files);
    }
  };
  if (variant === 'phone') {
    return (
      <PhoneBar
        label={label}
        placeholder={placeholder}
        value={value}
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        attach={attach}
        attachments={attachments}
        send={
          <SendButton
            size="md"
            label={sendLabel}
            blocked={blocked}
            gated={gated}
            tip={sendTipOf}
            touchTall={false}
            className="min-h-11 flex-none"
            onSend={onSend}
          />
        }
      />
    );
  }
  return (
    <div className={boxLayouts[variant]}>
      <div className={cx('relative grid', dropping !== null && 'min-h-[140px]')}>
        <TextArea
          gripEdge="top"
          prose
          minHeight={variant === 'panel' ? 96 : 48}
          aria-label={label}
          {...(placeholder === undefined ? {} : { placeholder })}
          {...(attachments === undefined ? {} : { above: attachments })}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        {dropping === null ? null : <DropTarget title={dropping} detail={dropDetail} />}
      </div>
      {/* the chips wrap among themselves; the buttons stay on one line at the right, so Send never
          drops under them when Stop or Pause joins the row mid-turn */}
      <div className="flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {attach === undefined ? null : <AttachButton attach={attach} />}
          {chips}
          {pane ? buttons : null}
        </div>
        <div className="flex flex-none items-center gap-1.5">
          <KeyHint variant={variant} takesFiles={attach !== undefined} verb={hintVerb} />
          {pane ? null : buttons}
          <SendButton
            size={size}
            label={sendLabel}
            blocked={blocked}
            gated={gated}
            tip={sendTipOf}
            touchTall={variant === 'page'}
            onSend={onSend}
          />
        </div>
      </div>
    </div>
  );
};
