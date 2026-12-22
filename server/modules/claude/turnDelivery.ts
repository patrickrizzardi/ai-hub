import type { CommandLifecycle } from './commandLifecycle';
import { startsTurn } from './drainReply';
import type { TurnRun } from './execute';

export const trackDelivery = (c: CommandLifecycle, run: TurnRun, afterResult: boolean): void => {
  if (c.state !== 'started') return;
  const nudge = run.hubSent.get(c.command_uuid);
  if (nudge !== undefined) {
    run.hubSent.delete(c.command_uuid);
    run.nudgesTaken.add(nudge.kind);
    run.nudgeBegun(nudge);
    run.emit({ type: 'nudge', kind: nudge.kind, text: nudge.text });
    return;
  }
  if (run.pending.delete(c.command_uuid)) {
    run.emit({ type: 'messageDelivered', id: c.command_uuid, ...startsTurn(afterResult) });
  } else if (run.opening?.id === c.command_uuid) {
    for (const id of run.opening.carried) run.emit({ type: 'messageDelivered', id });
    run.emit({ type: 'messageDelivered', id: run.opening.id });
    run.opening = null;
    run.control.arm();
  }
};
