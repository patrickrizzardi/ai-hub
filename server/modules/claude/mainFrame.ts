import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TurnRun } from './execute';
import { notePlanLimits } from './planLimits';

/*
 * What the turn does with one frame of the CLI's stream before its result (execute.ts readStream):
 * the plan's usage windows, the model, request and tool trackers, and, for a raw API stream event of
 * the main conversation, the context reading, the watchdog's context and the live blocks. O(1) per
 * frame.
 */
export const trackMainFrame = (m: SDKMessage, run: TurnRun): void => {
  // the plan's usage windows, reported on every request of a subscription run (planLimits.ts)
  if (m.type === 'rate_limit_event') {
    notePlanLimits(run.session.accountId, m.rate_limit_info);
    return;
  }
  run.models.note(m);
  run.requests.note(m);
  run.tools.note(m);
  // only raw API stream events from the main loop carry live deltas and usage
  if (m.type !== 'stream_event' || m.parent_tool_use_id !== null) return;
  run.context.handle(m.event);
  run.requests.handle(m.event);
  const used = run.context.used();
  if (used !== null) run.watch.context(used);
  run.stream.handle(m.event);
};
