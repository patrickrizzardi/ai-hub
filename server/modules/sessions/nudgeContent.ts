import {
  CONTEXT_NUDGE_MESSAGE,
  CONTEXT_NUDGE_TEXT,
  LATER_CONTEXT_NUDGE_MESSAGE,
  LATER_CONTEXT_NUDGE_TEXT,
  RUN_NUDGE_MESSAGE,
  RUN_NUDGE_TEXT,
} from './hubMessage';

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
