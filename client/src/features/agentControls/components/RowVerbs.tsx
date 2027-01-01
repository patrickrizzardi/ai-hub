import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { SessionView } from '@shared/validation/Session';

import { useAgentControl } from '../api/agentControls';
import { useControlNames } from '../api/useControlNames';
import { KillGlyph, PauseGlyph, PlayGlyph, StopGlyph } from '../../pauseAll/components/glyphs';
import { verbPlanOf } from './AgentVerbs';

/*
 * The verbs on an agent row of the Agents pane and the Activity tab (frame 2, section 2): at rest
 * the row shows its clock; on hover, or while it is the selected row, three 24 px icon buttons replace
 * it: Pause (dim), Stop (amber), Kill (red). A held row keeps a small Resume, and Kill on hover.
 * The row is a listbox option and takes the keyboard's arrow keys, so the icons are left out of the
 * tab order (the header carries the same verbs). A phone has no hover: it shows Kill on every row at
 * a 44 px target, and Pause and Stop sit with the selected agent in the Agents sheet.
 */

const icon =
  'grid size-6 place-items-center rounded-control transition-colors disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-35';

const RowIcon = ({
  label,
  tip,
  tone,
  onClick,
  disabled = false,
  className,
  children,
}: {
  readonly label: string;
  readonly tip: string;
  readonly tone: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <Tooltip content={tip}>
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled) onClick();
      }}
      className={cx(icon, tone, className)}
    >
      {children}
    </button>
  </Tooltip>
);

interface RowVerbsProps {
  readonly session: SessionView;
  readonly active: boolean;
  /** Opens the Stop or Kill dialog; the pane renders it, outside the row. */
  readonly onOpen: (verb: 'stop' | 'kill', sessionId: string) => void;
}

/** The row's verbs, or null for a row with none (retired, handed off, done and idle with no hold). */
export const RowVerbs = ({ session, active, onOpen }: RowVerbsProps): ReactElement | null => {
  const pause = useAgentControl('pause');
  const resume = useAgentControl('resume');
  const names = useControlNames();
  const plan = verbPlanOf(session, active);
  if (plan === 'none' || session.replacedBySessionId !== null) return null;
  const who = session.agentId === null ? 'this agent' : names.agentLabel(session.agentId);
  const idle = plan === 'idle';
  if (plan === 'held') {
    return (
      <span className="flex items-center gap-1">
        <Tooltip content={`Resume ${who}`}>
          <Button
            variant="secondary"
            size="sm"
            tabIndex={-1}
            className="max-sm:hidden"
            aria-label={`Resume ${who}`}
            onClick={(event) => {
              event.stopPropagation();
              resume.mutate({ sessionId: session.id });
            }}
          >
            <span className="text-acc">
              <PlayGlyph size={10} />
            </span>
            Resume
          </Button>
        </Tooltip>
        <span className="hidden group-hover/row:flex max-sm:flex">
          <RowIcon
            className="max-sm:size-11"
            label={`Kill ${who}`}
            tip={`Kill ${who} · drops its waiting messages and clears the hold. Asks you to confirm.`}
            tone="text-crit hover:bg-crit-soft"
            onClick={() => onOpen('kill', session.id)}
          >
            <KillGlyph size={11} />
          </RowIcon>
        </span>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <RowIcon
        className="max-sm:hidden"
        label={`Pause ${who}`}
        tip={`Pause ${who} · finishes the running tool call, then holds. Nothing is lost.`}
        tone="text-dim hover:bg-hover hover:text-fg"
        onClick={() => pause.mutate({ sessionId: session.id })}
        disabled={plan === 'pausing'}
      >
        <PauseGlyph size={11} />
      </RowIcon>
      <RowIcon
        className="max-sm:hidden"
        label={`Stop ${who}`}
        tip={
          idle
            ? 'Nothing running to stop'
            : `Stop ${who} · interrupts it now and holds it. Opens a live list first.`
        }
        tone="text-warn hover:bg-warn-soft"
        onClick={() => onOpen('stop', session.id)}
        disabled={idle}
      >
        <StopGlyph size={11} />
      </RowIcon>
      <RowIcon
        className="max-sm:size-11"
        label={`Kill ${who}`}
        tip={
          idle
            ? 'Nothing running to kill'
            : `Kill ${who} · drops its step and unread messages. Asks you to confirm.`
        }
        tone="text-crit hover:bg-crit-soft"
        onClick={() => onOpen('kill', session.id)}
        disabled={idle}
      >
        <KillGlyph size={11} />
      </RowIcon>
    </span>
  );
};
