import type { MapEntry, PickerEntry } from './types';

// The planning session and plan tools.
export const PLANNING_TOOLS = {
  mcp__hub__edit_plan: {
    category: 'planning',
    label: 'Plan Edit',
    description:
      "Edits a plan the agent leads, or whose leader it leads: every field but the owner's intent and the status",
    useFor: 'use for editing a committed plan',
    lookAlikes: [
      { notFor: "an open session's answer", instead: ['plan_revisit'] },
      { notFor: 'a proven-wrong strategic answer', instead: ['plan_revise_parent'] },
    ],
  },
  mcp__hub__archive_plan: {
    category: 'planning',
    label: 'Plan Archive',
    description:
      'Cancels a plan the agent leads, or whose leader it leads, with a reason, once every card on it is closed',
    useFor: 'use for cancelling a committed plan',
    lookAlikes: [{ notFor: 'ending an open session', instead: ['plan_abandon'] }],
  },
  mcp__hub__read_cancelled_plans: {
    category: 'planning',
    label: 'Plan Read Cancelled',
    description:
      'Lists the cancelled plans the task board read leaves out, with why each was cancelled',
    useFor: 'use for listing cancelled plans',
    lookAlikes: [{ notFor: 'live plans', instead: ['read_board'] }],
  },
  mcp__hub__plan_revise_parent: {
    category: 'planning',
    label: 'Plan Revise Parent',
    description:
      "Reopens a strategic plan's answer that an experiment round proved wrong, and flags what was built on it",
    useFor: 'use for reopening a strategic answer an experiment proved wrong',
    lookAlikes: [{ notFor: 'other plan edits', instead: ['edit_plan'] }],
  },
  mcp__hub__plan_start: {
    category: 'planning',
    label: 'Plan Start',
    description: 'Opens a guided planning session and asks its first question',
    useFor: 'use for opening a planning session for planned work',
    lookAlikes: [{ notFor: 'one card', instead: ['create_task'] }],
  },
  mcp__hub__plan_answer: {
    category: 'planning',
    label: 'Plan Answer',
    description: "Answers a planning session's question; a refused answer says why",
    useFor: "use for answering a planning session's current question",
    lookAlikes: [],
  },
  mcp__hub__plan_defer: {
    category: 'planning',
    label: 'Plan Defer',
    description: 'Skips the current planning question for now; it stays needed',
    useFor: 'use for skipping the current planning question',
    lookAlikes: [{ notFor: 'reopening an answered one', instead: ['plan_revisit'] }],
  },
  mcp__hub__plan_revisit: {
    category: 'planning',
    label: 'Plan Revisit',
    description: 'Reopens an earlier planning answer and the answers built on it',
    useFor: 'use for reopening an answered planning question',
    lookAlikes: [
      { notFor: 'skipping the current one', instead: ['plan_defer'] },
      { notFor: 'editing a committed plan', instead: ['edit_plan'] },
    ],
  },
  mcp__hub__plan_abandon: {
    category: 'planning',
    label: 'Plan Abandon',
    description:
      'Ends a planning session without committing it, cancelling its open card and empty plan',
    useFor: 'use for ending an open planning session',
    lookAlikes: [{ notFor: 'cancelling a committed plan', instead: ['archive_plan'] }],
  },
  mcp__hub__plan_status: {
    category: 'planning',
    label: 'Plan Status',
    description: "Shows where a planning session is, or lists the agent's open ones",
    useFor: 'use for where a planning session is, or your open ones',
    lookAlikes: [{ notFor: 'a committed plan', instead: ['read_plan'] }],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
