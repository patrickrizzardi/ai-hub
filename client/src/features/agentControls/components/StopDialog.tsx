import type { ReactElement } from 'react';
import { useRef } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import type { ControlsScope } from '@shared/validation/AgentControls';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { useAgentControl, useAllControl } from '../api/agentControls';
import { useControlNames } from '../api/useControlNames';
import {
  alsoHeldOf,
  letFinishIds,
  stopCounts,
  stopPrimaryLabel,
  stopPrimaryShort,
  waitingOnCount,
} from '../logic/dialogModel';
import {
  alsoHeldText,
  rowsAllFinished,
  stopDescription,
  stopSummary,
  stopTitle,
  targetLabelOf,
} from '../logic/dialogText';
import { useControlsDialog } from '../logic/useControlsDialog';
import { ControlsRows } from './ControlsRows';
import { ControlsSheet } from './ControlsSheet';
import { ListStatus } from './ListStatus';
import { PauseGlyph, StopGlyph } from '../../pauseAll/components/glyphs';

interface StopDialogProps {
  readonly scope: ControlsScope;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Stop all, or Stop on one agent and those below it (frame 3 of the approved mockup): the live list
 * of what it would interrupt, with "Let this finish" per agent. The primary, amber and focused, stops
 * now; "Pause instead" is the way out that loses nothing. Esc and Cancel close with nothing done.
 */
export const StopDialog = ({ scope, open, onOpenChange }: StopDialogProps): ReactElement => {
  const data = useControlsDialog(scope, 'stop');
  const phone = useMediaQuery('(max-width: 639px)');
  const primary = useRef<HTMLButtonElement>(null);
  const stopAll = useAllControl('stop');
  const stopOne = useAgentControl('stop');
  const pauseAll = useAllControl('pause');
  const pauseOne = useAgentControl('pause');
  const { rows, ticked, preview } = data;
  const names = useControlNames([
    ...rows.map((row) => row.session.sessionId),
    ...(preview?.sessions.map((session) => session.sessionId) ?? []),
  ]);
  const counts = stopCounts(rows, ticked);
  const mutations = [stopAll, stopOne, pauseAll, pauseOne];
  const pending = mutations.some((mutation) => mutation.isPending);
  const failure = mutations.find((mutation) => mutation.error !== null)?.error ?? null;
  const onDone = { onSuccess: (): void => onOpenChange(false) };

  const stopNow = (): void => {
    const letFinish = letFinishIds(rows, ticked);
    const request = letFinish.length === 0 ? {} : { letFinish };
    if (scope.kind === 'all') stopAll.mutate(request, onDone);
    else stopOne.mutate({ sessionId: scope.sessionId, request }, onDone);
  };
  const pauseInstead = (): void => {
    if (scope.kind === 'all') pauseAll.mutate(undefined, onDone);
    else pauseOne.mutate({ sessionId: scope.sessionId }, onDone);
  };

  const target =
    scope.kind === 'agent'
      ? (rows.find((row) => row.session.sessionId === scope.sessionId)?.session ??
        preview?.sessions[0])
      : undefined;
  const lead = target === undefined ? null : names.leadLabelOf(target);
  const live = rows.filter((row) => !row.finished).length;
  const held = preview === null ? [] : alsoHeldOf(preview.sessions, rows);
  const primaryLabel = phone ? stopPrimaryShort(rows, ticked) : stopPrimaryLabel(rows, ticked);

  return (
    <ControlsSheet
      open={open}
      onOpenChange={onOpenChange}
      tone="warn"
      icon={<StopGlyph size={12} />}
      title={stopTitle(scope, live, targetLabelOf(target, names.agentName))}
      description={stopDescription(scope, lead)}
      live={data.status === 'ready'}
      focusRef={primary}
      focusReady={data.status === 'ready' && rows.length > 0}
      footer={
        <>
          {failure === null ? null : (
            <p role="alert" className="m-0 text-ui text-crit">
              Couldn’t stop: {failure.message}. Nothing was interrupted.
            </p>
          )}
          <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
            <p className="m-0 mr-auto text-label text-prose">
              {stopSummary(rowsAllFinished(rows), counts.now, counts.after)}
            </p>
            <div className="flex items-center gap-2 max-sm:grid max-sm:grid-cols-2">
              <Button
                variant="warn"
                size="md"
                ref={primary}
                disabled={data.status !== 'ready' || rows.length === 0 || pending}
                onClick={stopNow}
                className="focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:order-first max-sm:col-span-full max-sm:min-h-11 sm:order-last"
              >
                {pending ? (
                  <Spinner size={12} tone="warn" label="Stopping" />
                ) : (
                  <StopGlyph size={10} />
                )}
                {primaryLabel}
              </Button>
              <Button
                variant="ghost"
                size="md"
                disabled={pending}
                onClick={pauseInstead}
                className="max-sm:min-h-11"
              >
                <PauseGlyph size={10} />
                Pause instead
                <span className="text-dim max-sm:hidden">· nothing lost</span>
              </Button>
              <Button
                variant="secondary"
                size="md"
                disabled={pending}
                onClick={() => onOpenChange(false)}
                className="max-sm:min-h-11"
              >
                Cancel
              </Button>
            </div>
          </div>
        </>
      }
    >
      <ListStatus
        data={data}
        reading="Reading what would be interrupted…"
        failed="Couldn’t read what would be interrupted"
        empty="Nothing is running."
      />
      {rows.length === 0 ? null : (
        <ControlsRows
          verb="stop"
          rows={rows}
          ticked={ticked}
          onTick={data.onTick}
          onTickAll={data.onTickAll}
          now={data.now}
          skew={data.skew}
          names={names}
        />
      )}
      {held.length === 0 ? null : (
        <p className="m-0 border-b border-line px-[18px] py-2.5 text-label text-dim">
          <b className="font-medium text-prose">Also held, nothing running: </b>
          {alsoHeldText(held, names.agentName, names.agentLabel, (session) =>
            waitingOnCount(preview?.sessions ?? [], session),
          )}
        </p>
      )}
    </ControlsSheet>
  );
};
