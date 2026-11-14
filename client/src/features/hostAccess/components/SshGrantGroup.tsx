import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import { CanAskSwitch } from './CanAskSwitch';
import { LayerLine } from './LayerLine';
import { LevelToggle } from './LevelToggle';
import {
  useGrantSshAccess,
  useRevokeSshAccess,
  useServers,
  useSshAccess,
  useSshSettings,
} from '../api/queries';
import type { SshAccess, SshAccessLevel } from '../api/types';
import type { GrantClock, TickState } from '../logic/grantClock';
import {
  endsLabel,
  grantClock,
  hoursToKeep,
  MAX_GRANT_HOURS,
  parseGrantHours,
  timeLeftLabel,
} from '../logic/grantClock';

/** How long the next grant lasts: a number of hours (as typed), or no limit. */
interface TimerChoice {
  readonly mode: 'hours' | 'noLimit';
  readonly hoursText: string;
}

/** An hour is the default: the ssh tool runs commands, so a grant ends unless the user says otherwise. */
const defaultChoice: TimerChoice = { mode: 'hours', hoursText: '1' };

/** The hours to send for a choice, null for no limit, undefined when the typed hours are not valid. */
const hoursOf = (choice: TimerChoice): number | null | undefined =>
  choice.mode === 'noLimit' ? null : (parseGrantHours(choice.hoursText) ?? undefined);

const linkLook = 'text-acc underline decoration-acc-dash underline-offset-2';

const tickColour = (tick: TickState, soon: boolean): string => {
  if (tick === 'gone') {
    return 'bg-surface-3';
  }
  return soon ? 'bg-warn' : 'bg-acc';
};

/** The grant clock: one tick per hour, going dark as it runs; amber under 15 minutes. */
const Ticks = ({
  clock,
}: {
  readonly clock: Extract<GrantClock, { kind: 'timed' }>;
}): ReactElement => (
  <div
    aria-hidden="true"
    className="grid h-2 w-[140px] gap-0.5 max-sm:w-full"
    style={{ gridTemplateColumns: `repeat(${clock.ticks.length}, 1fr)` }}
  >
    {clock.ticks.map((tick, index) => (
      <i
        key={index}
        className={cx(
          'rounded-[1px]',
          tickColour(tick, clock.soon),
          tick === 'part' && 'opacity-60',
        )}
      />
    ))}
  </div>
);

/** What the timer says now: time left and the clock time it ends, "no limit", or no access. */
const TimerState = ({
  clock,
  now,
}: {
  readonly clock: GrantClock;
  readonly now: number;
}): ReactElement => {
  if (clock.kind === 'timed') {
    return (
      <span
        className={cx('font-mono text-meta leading-[1.35]', clock.soon ? 'text-warn' : 'text-dim')}
      >
        <b className={cx('font-medium', clock.soon ? 'text-warn' : 'text-fg')}>
          {timeLeftLabel(clock.msLeft)}
        </b>{' '}
        · ends {endsLabel(clock.endsAt, now)}
      </span>
    );
  }
  if (clock.kind === 'noLimit') {
    return (
      <span className="font-mono text-meta leading-[1.35] font-medium text-warn">
        no limit, until you revoke it
      </span>
    );
  }
  if (clock.kind === 'ended') {
    return (
      <span className="font-mono text-meta leading-[1.35] text-dim">
        Ended {endsLabel(clock.endedAt, now)} · no access now
      </span>
    );
  }
  return <span className="font-mono text-meta leading-[1.35] text-dim">No access</span>;
};

/** The trigger's words: the live grant's length, else what the next grant will be. */
const triggerWords = (access: SshAccess | null, clock: GrantClock, choice: TimerChoice): string => {
  if (clock.kind === 'noLimit' || (clock.kind === 'none' && choice.mode === 'noLimit')) {
    return 'No limit';
  }
  if (clock.kind === 'timed' && access?.expiresAt !== null && access !== null) {
    const hours = Math.round((clock.endsAt - Date.parse(access.createdAt)) / 3_600_000);
    return `For ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  const hours = parseGrantHours(choice.hoursText);
  return hours === null ? 'For … hours' : `For ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
};

const TimerPicker = ({
  trigger,
  choice,
  granted,
  pending,
  now,
  onApply,
}: {
  readonly trigger: string;
  readonly choice: TimerChoice;
  readonly granted: boolean;
  readonly pending: boolean;
  readonly now: number;
  readonly onApply: (choice: TimerChoice) => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(choice);
  const hours = parseGrantHours(draft.hoursText);
  const valid = draft.mode === 'noLimit' || hours !== null;
  const radio = (selected: boolean): string =>
    cx(
      'mt-0.5 size-3.5 flex-none rounded-round ring-[1.5px] ring-faint ring-inset',
      selected && 'bg-acc ring-acc',
    );
  return (
    <RadixPopover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(choice);
        }
        setOpen(next);
      }}
    >
      <RadixPopover.Trigger asChild>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Timer: ${trigger}`}
          disabled={pending}
          className="max-sm:min-h-11"
        >
          {trigger} ▾
        </Button>
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align="start"
          sideOffset={4}
          aria-label="How long ssh access lasts"
          className="z-30 grid w-[300px] max-w-[calc(100vw-32px)] gap-1 rounded-control bg-surface-2 p-1.5 ring-1 ring-line-strong"
        >
          <div role="radiogroup" aria-label="Timer" className="grid gap-0.5">
            <label className="grid cursor-pointer grid-cols-[16px_1fr] gap-2 rounded-control p-2 text-ui text-prose hover:bg-hover">
              <input
                type="radio"
                name="ssh-timer"
                className="sr-only"
                checked={draft.mode === 'hours'}
                onChange={() => setDraft({ ...draft, mode: 'hours' })}
              />
              <span aria-hidden="true" className={radio(draft.mode === 'hours')} />
              <span>
                For a number of hours
                <span className="mt-1.5 flex items-center gap-1.5">
                  <input
                    aria-label="Hours"
                    inputMode="numeric"
                    value={draft.hoursText}
                    onFocus={() => setDraft({ ...draft, mode: 'hours' })}
                    onChange={(event) => setDraft({ mode: 'hours', hoursText: event.target.value })}
                    aria-invalid={draft.mode === 'hours' && hours === null}
                    className="h-7 w-14 rounded-control bg-bg px-2 font-mono text-label text-fg ring-1 ring-line outline-none ring-inset focus:ring-acc-edge aria-invalid:ring-crit"
                  />
                  <span className="text-small text-dim">
                    {hours === null
                      ? `1 to ${MAX_GRANT_HOURS}`
                      : `hours, ends ${endsLabel(now + hours * 3_600_000, now)}`}
                  </span>
                </span>
              </span>
            </label>
            <label className="grid cursor-pointer grid-cols-[16px_1fr] gap-2 rounded-control p-2 text-ui text-prose hover:bg-hover">
              <input
                type="radio"
                name="ssh-timer"
                className="sr-only"
                checked={draft.mode === 'noLimit'}
                onChange={() => setDraft({ ...draft, mode: 'noLimit' })}
              />
              <span aria-hidden="true" className={radio(draft.mode === 'noLimit')} />
              <span>
                No limit
                <small className="mt-0.5 block text-small leading-[1.4] text-dim">
                  No end. You revoke it.
                </small>
              </span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!valid}
              onClick={() => {
                onApply(draft);
                setOpen(false);
              }}
            >
              {granted ? 'Set timer' : 'Use this timer'}
            </Button>
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};

/**
 * The agent's Tools tab › Server access: one `ssh` tick with an observe/admin toggle and a timer of N
 * hours or no limit, the time left, and Revoke. A change applies at once (PUT or DELETE on /agents/:id/ssh-access, the
 * hub's answer swapped in), not with Save agent: the grant is the user's own, kept on the hub, not
 * part of the agent's definition. Ticking grants for the chosen timer, 1 hour unless changed, at the chosen level (observe unless
 * changed); the toggle on a live grant flips its level, sending the whole hours left again (the
 * hub restarts the timer), and before a tick it only picks the level the tick will grant; the
 * timer picker on a live grant replaces it with a new one from now; unticking or Revoke ends it.
 * When a timer runs out access ends and the row reads "No access". The base grant only: a layer
 * from an approved request is not shown here.
 */
export const SshGrantGroup = ({
  agentId,
  agentName,
}: {
  readonly agentId: number;
  readonly agentName: string;
}): ReactElement => {
  const access = useSshAccess(agentId);
  const settings = useSshSettings();
  const servers = useServers();
  const grant = useGrantSshAccess(agentId);
  const revoke = useRevokeSshAccess(agentId);
  const now = useNow();
  const [choice, setChoice] = useState<TimerChoice>(defaultChoice);
  const [nextLevel, setNextLevel] = useState<SshAccessLevel>('observe');
  const pending = grant.isPending || revoke.isPending;
  const base = access.data?.base ?? null;
  const clock = grantClock(base, now);
  const granted = clock.kind === 'timed' || clock.kind === 'noLimit';
  const failure = grant.error ?? revoke.error;
  // temporary access from an approved request, over the base: read-only here, with its own Revoke
  const layer = access.data?.layer ?? null;
  const layerClock = grantClock(layer, now);
  const layered = layerClock.kind === 'timed' || layerClock.kind === 'noLimit';

  // a live base is read at its own level; with none, the level the next grant will have
  const level = granted && base !== null ? base.level : nextLevel;

  const give = (next: TimerChoice, giveLevel: SshAccessLevel): void => {
    const hours = hoursOf(next);
    if (hours === undefined) {
      return;
    }
    revoke.reset();
    grant.mutate({ level: giveLevel, hours });
  };
  const pickLevel = (next: SshAccessLevel): void => {
    if (!granted) {
      setNextLevel(next);
      return;
    }
    // a flip is one more grant at the other level; the timer restarts, so the hours left are sent again
    revoke.reset();
    grant.mutate({ level: next, hours: hoursToKeep(clock) });
  };
  const take = (): void => {
    grant.reset();
    revoke.mutate(undefined);
  };

  const renderBody = (): ReactElement => {
    if (access.isPending) {
      return <Spinner label="Loading ssh access" />;
    }
    if (access.isError && access.data === undefined) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2.5 text-ui text-crit">
          ✕ Couldn’t load this agent’s ssh access: {describeFailure(access.error).message}
          <Button variant="secondary" size="sm" onClick={() => inBackground(access.refetch())}>
            Retry
          </Button>
        </div>
      );
    }
    return (
      <>
        {layer !== null && layered ? (
          <LayerLine
            layer={layer}
            base={base}
            now={now}
            clockView={
              <div className="grid min-w-0 gap-1.5">
                <TimerState clock={layerClock} now={now} />
                {layerClock.kind === 'timed' ? <Ticks clock={layerClock} /> : null}
              </div>
            }
          />
        ) : null}
        <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-[minmax(150px,1fr)_auto_auto_minmax(200px,1.15fr)_auto] sm:items-center">
          <label className="flex min-w-0 items-start gap-2.5">
            <Checkbox
              checked={granted}
              disabled={pending}
              aria-label={`Give ${agentName} the ssh tool`}
              onCheckedChange={(tick) => {
                if (tick) {
                  give(choice, level);
                } else {
                  take();
                }
              }}
            />
            <span className="grid gap-0.5">
              <b className="font-mono text-row leading-[1.3] font-medium">
                {layered ? '↳ ssh, underneath' : 'ssh'}
              </b>
              <small className="text-small leading-[1.4] text-dim">
                {layered
                  ? 'The tick and timer set the base access, which takes over when the temporary access ends.'
                  : 'Runs probes and commands on your servers, as each server’s SSH user.'}
              </small>
            </span>
          </label>
          <LevelToggle level={level} disabled={pending} onChange={pickLevel} />
          <TimerPicker
            trigger={triggerWords(base, clock, choice)}
            choice={choice}
            granted={granted}
            pending={pending}
            now={now}
            onApply={(next) => {
              setChoice(next);
              if (granted) {
                give(next, level);
              }
            }}
          />
          <div className="grid min-w-0 gap-1.5">
            <TimerState clock={clock} now={now} />
            {clock.kind === 'timed' ? <Ticks clock={clock} /> : null}
          </div>
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={!granted || pending}
              className="max-sm:min-h-11 max-sm:w-full"
              onClick={take}
            >
              Revoke
            </Button>
          </div>
        </div>
      </>
    );
  };
  const notice = ((): ReactElement | null => {
    if (settings.data?.sshEnabled === false) {
      return (
        <p className="m-0 text-label leading-normal text-prose">
          <b className="font-medium text-fg">SSH is off,</b> so no agent can reach your servers.
          This access applies again when you{' '}
          <Link to="/settings/toolchains#ssh" className={linkLook}>
            turn SSH on
          </Link>
          .
        </p>
      );
    }
    if (servers.data?.length === 0) {
      return (
        <p className="m-0 text-label leading-normal text-prose">
          You have no servers yet. Add one in{' '}
          <Link to="/settings/toolchains#ssh" className={linkLook}>
            Settings › Toolchains › SSH
          </Link>
          .
        </p>
      );
    }
    return null;
  })();
  return (
    <section
      aria-labelledby="ssh-grant-title"
      className="flex-none overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
    >
      <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-2.5">
        <h3 id="ssh-grant-title" className="m-0 text-label leading-none font-medium">
          Server access
        </h3>
        <Badge tone="outline" size="sm" className="border border-dashed">
          your servers
        </Badge>
        <span className="min-w-[240px] flex-1 text-small leading-[1.4] text-dim">
          Applies at once, not with Save. Every probe and command is in the{' '}
          <Link to="/settings/toolchains#command-log" className={linkLook}>
            command log
          </Link>
          . When a timer ends, access ends.
        </span>
      </div>
      <div className="grid gap-2.5 border-t border-line px-3.5 py-3">
        <CanAskSwitch agentId={agentId} agentName={agentName} />
        {notice}
        {renderBody()}
        {failure === null ? null : (
          <span role="alert" className="text-small leading-[1.4] text-crit">
            ✕ Not changed: the hub answered “{describeFailure(failure).message}”.{' '}
            {granted ? 'Still granted.' : 'Still no access.'}
          </span>
        )}
      </div>
    </section>
  );
};
