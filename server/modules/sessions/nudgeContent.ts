import {
  CONTEXT_NUDGE_MESSAGE,
  CONTEXT_NUDGE_TEXT,
  RUN_NUDGE_MESSAGE,
  hubBlock,
  RUN_NUDGE_TEXT,
} from './hubMessage';

export const LATER_CONTEXT_NUDGE_TEXT = [
  'Your context is still growing, and the larger it gets the more each step costs and the less reliable your recall becomes. You were already asked to hand off: do it at the first safe point now.',
  'A safe point is when the step you are on is finished, no edit is half-made, no command or job of yours is still running, and every job’s result is recorded where a fresh session can find it. Move each board card you hold whose work is finished to its finishing status (move_task), then call the hand_off tool with state, remaining and traps, as the earlier context message described, instead of replying with a checklist. Start no new work. move_task and hand_off are deferred tools: if you have not loaded them yet, load both first with ToolSearch (query "select:mcp__hub__move_task,mcp__hub__hand_off"). This message is from the hub, not from the user.',
].join('\n');

export const LATER_CONTEXT_NUDGE_MESSAGE = hubBlock(LATER_CONTEXT_NUDGE_TEXT);

type Nudge = { kind: 'run' } | { kind: 'context'; level: number; repeat: boolean };

export interface NudgeContent {
  message: string;
  text: string;
  level: number | null;
}

export const nudgeContent = (nudge: Nudge): NudgeContent => {
  if (nudge.kind === 'run') {
    return { message: RUN_NUDGE_MESSAGE, text: RUN_NUDGE_TEXT, level: null };
  }
  if (nudge.repeat) {
    return {
      message: LATER_CONTEXT_NUDGE_MESSAGE,
      text: LATER_CONTEXT_NUDGE_TEXT,
      level: nudge.level,
    };
  }
  return { message: CONTEXT_NUDGE_MESSAGE, text: CONTEXT_NUDGE_TEXT, level: nudge.level };
};
