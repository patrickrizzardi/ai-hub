import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { SessionView } from '@shared/validation/Session';

import { useAgentControl } from '../api/agentControls';
import { useControlNames } from '../api/useControlNames';
import { KillGlyph, PauseGlyph, PlayGlyph, StopGlyph } from '../../pauseAll/components/glyphs';
import { useAgentVerbDialog } from './AgentVerbDialog';

/** Which verbs a session offers now; also what each shows as. */
export type VerbPlan =
  | 'none'
  /** Running or waiting, nothing pending: Pause, Stop, Kill. */
  | 'running'
  /** No run open and no hold: Pause alone works. */
  | 'idle'
  /** Pause was clicked and its tool call is still running: "Pausing…", Stop now, Kill. */
  | 'pausing'
  /** Held (paused or stopped): Resume, Kill. */
  | 'held';

export const verbPlanOf = (session: SessionView, active: boolean): VerbPlan => {
  if (session.retired) return 'none';
  if (session.pause === 'paused') return 'held';
  if (session.pause === 'pausing') return 'pausing';
  return active ? 'running' : 'idle';
};

interface AgentVerbsProps {
  readonly session: SessionView;
  /** The agent is working: a run is open, or a message just started one. */
  readonly active: boolean;
  /** A row of equal-width 44 px buttons on a phone, as the session header draws it. */
  readonly stretch?: boolean;
}

interface VerbSetProps {
  readonly plan: VerbPlan;
  readonly who: string;
  readonly button: string;
  readonly onOpen: (verb: 'stop' | 'kill') => void;
}

const ResumeVerb = ({
  button,
  stopped,
  pending,
  onResume,
}: {
  readonly button: string;
  readonly stopped: boolean;
  readonly pending: boolean;
  readonly onResume: () => void;
}): ReactElement => (
  <Tooltip
    content={
      stopped
        ? 'Delivers what waits, in order; it carries on, told it was stopped mid-step.'
        : 'Delivers what waits, in order; it carries on.'
    }
  >
    <Button variant="secondary" size="sm" disabled={pending} onClick={onResume} className={button}>
      <span className="text-acc">
        <PlayGlyph size={10} />
      </span>
      Resume
    </Button>
  </Tooltip>
);

/** Pause was clicked and its tool call still runs: a disabled "Pausing…" and Stop now. */
const PausingVerbs = ({ button, onOpen }: VerbSetProps): ReactElement => (
  <>
    <Button
      variant="warn-outline"
      size="sm"
      disabled
      aria-label="Pausing…"
      className={cx(button, 'disabled:opacity-100')}
    >
      <Spinner size={11} tone="warn" label="Pausing" />
      Pausing…
    </Button>
    <Tooltip content="Cuts the running tool call short and holds now. Opens the Stop list first.">
      <Button variant="warn-outline" size="sm" onClick={() => onOpen('stop')} className={button}>
        <StopGlyph size={10} />
        Stop now
      </Button>
    </Tooltip>
  </>
);

const RunningVerbs = ({
  plan,
  who,
  button,
  onOpen,
  pending,
  onPause,
}: VerbSetProps & { readonly pending: boolean; readonly onPause: () => void }): ReactElement => {
  const idle = plan === 'idle';
  const stopTip = idle
    ? 'Nothing running to stop'
    : `Interrupts ${who} now and holds it. The cut step’s partial output is lost. Opens a live list first.`;
  return (
    <>
      <Tooltip content={`Finishes the running tool call, then holds ${who}. Nothing is lost.`}>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending}
          onClick={onPause}
          className={button}
        >
          <PauseGlyph size={10} />
          Pause
        </Button>
      </Tooltip>
      <Tooltip content={stopTip}>
        <Button
          variant="warn-outline"
          size="sm"
          aria-disabled={idle ? true : undefined}
          onClick={idle ? undefined : () => onOpen('stop')}
          className={button}
        >
          <StopGlyph size={10} />
          Stop
        </Button>
      </Tooltip>
    </>
  );
};

const KillVerb = ({ plan, who, button, onOpen }: VerbSetProps): ReactElement => {
  const idle = plan === 'idle';
  return (
    <Tooltip
      content={
        idle
          ? 'Nothing running to kill'
          : `Drops ${who}’s step and unread messages. Asks you to confirm.`
      }
    >
      <Button
        variant="danger"
        size="sm"
        aria-disabled={idle ? true : undefined}
        onClick={idle ? undefined : () => onOpen('kill')}
        className={button}
      >
        <KillGlyph size={10} />
        Kill
      </Button>
    </Tooltip>
  );
};

/**
 * Pause, Stop and Kill, and Resume while held, for one agent (frame 2 of the approved mockup): the
 * three always in the same order, glyph and colour, so a verb never changes its place. Pause acts at
 * once, Stop and Kill open their live dialog, Resume acts at once. Idle: Stop and Kill are disabled
 * (nothing running). Retired: no verbs.
 */
export const AgentVerbs = ({
  session,
  active,
  stretch = false,
}: AgentVerbsProps): ReactElement | null => {
  const pause = useAgentControl('pause');
  const resume = useAgentControl('resume');
  const { open, dialog } = useAgentVerbDialog();
  const names = useControlNames();
  const plan = verbPlanOf(session, active);
  if (plan === 'none') return null;
  const who = session.agentId === null ? 'this agent' : names.agentLabel(session.agentId);
  const failure = pause.error ?? resume.error;
  const pauseNow = (): void => pause.mutate({ sessionId: session.id });
  const button = cx('h-7 px-3 max-sm:flex-1', stretch && 'max-sm:min-h-11');
  const verbProps: VerbSetProps = {
    plan,
    who,
    button,
    onOpen: (verb) => open(verb, session.id),
  };
  return (
    <>
      <span
        role="group"
        aria-label={`Controls for ${who}`}
        className={cx('flex items-center gap-1.5', stretch && 'max-sm:w-full')}
      >
        {plan === 'held' ? (
          <ResumeVerb
            button={button}
            stopped={session.hold?.stopped === true}
            pending={resume.isPending}
            onResume={() => resume.mutate({ sessionId: session.id })}
          />
        ) : null}
        {plan === 'pausing' ? <PausingVerbs {...verbProps} /> : null}
        {plan === 'running' || plan === 'idle' ? (
          <RunningVerbs {...verbProps} pending={pause.isPending} onPause={pauseNow} />
        ) : null}
        <KillVerb {...verbProps} />
      </span>
      {failure === null ? null : (
        <span role="alert" className="basis-full text-small text-crit">
          {failure.message}
        </span>
      )}
      {dialog}
    </>
  );
};
