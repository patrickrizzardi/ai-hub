import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { MarkTool } from '../logic/marks';
import { toolInfos } from '../logic/marks';

export type EarlierMarks = 'dim' | 'hide';

interface MarkToolbarProps {
  readonly tool: MarkTool;
  readonly onTool: (tool: MarkTool) => void;
  readonly earlier: EarlierMarks;
  readonly onEarlier: (mode: EarlierMarks) => void;
  readonly earlierCount: number;
  readonly total: number;
  readonly outside: number;
  readonly guests: number;
  readonly unsent: number;
  /** An artifact with no version has nothing to mark: the tools are off. */
  readonly disabled?: boolean;
  readonly offReason?: string | null;
  readonly redrawing?: { readonly tool: MarkTool; readonly number: number } | null;
}

const segment =
  'inline-flex min-h-7 cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 items-center gap-1.5 rounded-chip border-0 px-2.5 py-1.5 text-ui font-medium whitespace-nowrap max-sm:size-10 max-sm:justify-center max-sm:p-0';

/** The segmented look of the mockup: pressed is the raised fill with a hairline, its icon cyan. */
const pressedLook = (pressed: boolean): string =>
  pressed
    ? 'bg-hover text-fg ring-1 ring-line-strong ring-inset'
    : 'bg-transparent text-dim hover:text-fg';

/**
 * The markup bar above the artifact (docs/mockups/artifacts.html). Interact (V) is the default and
 * lets the pointer through to the artifact; Circle (O), Arrow (A), Freehand (F) and Comment (C)
 * draw. The rest of the row is the earlier-versions switch (only once an earlier version has marks) and the mark counts.
 */
export const MarkToolbar = ({
  tool,
  onTool,
  earlier,
  onEarlier,
  earlierCount,
  total,
  outside,
  guests,
  unsent,
  disabled = false,
  offReason = null,
  redrawing = null,
}: MarkToolbarProps): ReactElement => (
  <div className="flex flex-none flex-wrap items-center gap-2.5 border-b border-line px-3 py-2 max-sm:flex-nowrap max-sm:gap-1.5 max-sm:px-2 max-sm:py-1.5">
    <div
      role="toolbar"
      aria-label="Markup tools"
      className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset"
    >
      {toolInfos.map((info) => (
        <button
          key={info.tool}
          type="button"
          aria-pressed={tool === info.tool}
          disabled={
            disabled || offReason !== null || (redrawing !== null && redrawing.tool !== info.tool)
          }
          aria-keyshortcuts={info.key}
          title={`${info.label} (${info.key})`}
          onClick={() => onTool(info.tool)}
          className={cx(segment, pressedLook(tool === info.tool), 'group')}
        >
          <Icon name={info.icon} size={14} className={tool === info.tool ? 'text-acc' : ''} />
          <span className="max-sm:sr-only">{info.label}</span>
          <kbd className="rounded-chip px-1 py-0.5 font-mono text-micro text-dim ring-1 ring-line ring-inset max-sm:hidden">
            {info.key}
          </kbd>
        </button>
      ))}
    </div>
    {redrawing === null ? null : (
      <span role="status" className="text-small text-prose">
        Redrawing mark {redrawing.number}: draw a new {redrawing.tool}. Esc keeps the old one.
      </span>
    )}
    {offReason === null ? null : (
      <span className="text-small text-dim max-sm:hidden">{offReason}</span>
    )}
    {earlierCount === 0 ? null : (
      <>
        <span className="text-small whitespace-nowrap text-dim max-sm:hidden">Earlier marks</span>
        <div
          role="group"
          aria-label="Marks from earlier versions"
          className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 ring-1 ring-line ring-inset max-sm:hidden"
        >
          {(['dim', 'hide'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={earlier === mode}
              onClick={() => onEarlier(mode)}
              className={cx(segment, pressedLook(earlier === mode))}
            >
              {mode === 'dim' ? 'Dimmed' : 'Hidden'}
              {mode === 'dim' ? (
                <em className="font-mono text-small text-dim not-italic">{earlierCount}</em>
              ) : null}
            </button>
          ))}
        </div>
      </>
    )}
    <span className="ml-auto inline-flex items-center gap-1.5 text-small whitespace-nowrap text-dim max-sm:hidden">
      <b className="font-mono font-medium text-fg">{total}</b> {total === 1 ? 'mark' : 'marks'} ·{' '}
      {outside === 0 ? null : (
        <>
          <span className="text-mark-ext">
            {outside} outside{guests === 0 ? '' : ` (${guests} guest)`}
          </span>{' '}
          ·{' '}
        </>
      )}
      {unsent === 0 ? (
        <span className="text-ok">all sent</span>
      ) : (
        <span className="text-mark">
          {unsent} {unsent === 1 ? 'change' : 'changes'} not sent
        </span>
      )}
    </span>
  </div>
);
