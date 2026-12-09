import type { MapEntry, PickerEntry } from './types';

export const BOARD_TOOLS = {
  mcp__hub__read_board: {
    category: 'board',
    label: 'Board Read',
    description: 'Lists the task board cards the agent can see',
    useFor: 'use for listing cards and plans',
    lookAlikes: [
      { notFor: 'one card', instead: ['read_task'] },
      { notFor: 'one plan', instead: ['read_plan'] },
      { notFor: 'cancelled plans', instead: ['read_cancelled_plans'] },
    ],
  },
  mcp__hub__read_task: {
    category: 'board',
    label: 'Board Read Task',
    description: 'Reads one card whole: its dependencies, checklist, notes and history',
    useFor: 'use for one card whole',
    lookAlikes: [{ notFor: 'the list', instead: ['read_board'] }],
  },
  mcp__hub__read_plan: {
    category: 'board',
    label: 'Board Read Plan',
    description:
      'Reads one plan whole, with its body, for a plan in a project the agent is attached to (by hand or through its org group)',
    useFor: 'use for one committed plan whole',
    lookAlikes: [
      { notFor: 'the list', instead: ['read_board'] },
      { notFor: 'a planning session', instead: ['plan_status'] },
      { notFor: 'its review', instead: ['read_aar_pack'] },
    ],
  },
  mcp__hub__accept_task: {
    category: 'board',
    label: 'Board Accept Task',
    description: 'Starts a queued card assigned to the agent',
    useFor: 'use for starting a queued card assigned to you',
    lookAlikes: [{ notFor: 'any other status move', instead: ['move_task'] }],
  },
  mcp__hub__move_task: {
    category: 'board',
    label: 'Board Move Task',
    description: 'Moves a card to another status, where the move rules allow it',
    useFor: "use for changing a card's status",
    lookAlikes: [
      { notFor: 'fields', instead: ['update_task'] },
      { notFor: 'starting a queued card', instead: ['accept_task'] },
      { notFor: 'verdicts', instead: ['submit_verdict'] },
    ],
  },
  mcp__hub__update_task: {
    category: 'board',
    label: 'Board Update Task',
    description: "Edits a card's fields, notes and checklist",
    useFor: "use for editing a card's fields, notes and checklist",
    lookAlikes: [{ notFor: 'changing status', instead: ['move_task'] }],
  },
  mcp__hub__create_task: {
    category: 'board',
    label: 'Board Create Task',
    description: 'Adds a card to the backlog',
    useFor: 'use for one board card',
    lookAlikes: [
      { notFor: 'planned work', instead: ['plan_start'] },
      { notFor: 'a GitHub issue', instead: ['issue_create'] },
      { notFor: 'your checklist', instead: ['TodoWrite'] },
    ],
  },
  mcp__hub__record_lesson: {
    category: 'board',
    label: 'Board Record Lesson',
    description: "Records a lesson from a plan's after action review, pending a lead's approval",
    useFor: "use for one lesson from a plan's review",
    lookAlikes: [
      { notFor: 'the whole review', instead: ['submit_aar'] },
      { notFor: 'hub code changes', instead: ['suggest_hub_change'] },
    ],
  },
  mcp__hub__read_aar_pack: {
    category: 'board',
    label: 'Board Read AAR Pack',
    description:
      "Reads a plan's after action review pack and questions, to learn why some plans execute better than others; for the plan's leader or a lead of it",
    useFor: "use for a plan's after-action review pack and questions",
    lookAlikes: [{ notFor: 'the plan', instead: ['read_plan'] }],
  },
  mcp__hub__submit_aar: {
    category: 'board',
    label: 'Board Submit AAR',
    description:
      "Stores a finished plan's after action review, every cause quoted from the pack; for the plan's leader or a lead of it",
    useFor: "use for storing a finished plan's whole review",
    lookAlikes: [{ notFor: 'one lesson', instead: ['record_lesson'] }],
  },
  mcp__hub__submit_verdict: {
    category: 'board',
    label: 'Board Submit Verdict',
    description:
      "Records a verifier session's pass or fail on the card it was launched to check; granted by the agent's verifier lens; the verifier session alone is also served read_task (that card only), pr_checks and ci_logs",
    useFor: "use for a verifier's pass or fail on its card",
    lookAlikes: [{ notFor: 'a status move', instead: ['move_task'] }],
  },
  mcp__hub__report_understanding: {
    category: 'board',
    label: 'Board Report Understanding',
    description:
      "Logs the agent's restatement of an accepted card and its unclear points, and tells its dispatcher the points",
    useFor: 'use for a non-blocking restatement of an accepted card',
    lookAlikes: [{ notFor: 'a blocking question', instead: ['ask_agent'] }],
  },
  mcp__hub__mark_lesson_applied: {
    category: 'board',
    label: 'Board Mark Lesson Applied',
    description:
      'Marks an approved lesson applied once its change is made, when the owner sent the lesson to this agent',
    useFor: "use for confirming an approved lesson's change is made",
    lookAlikes: [{ notFor: 'approving or archiving', instead: ['review_lesson'] }],
  },
  mcp__hub__review_lesson: {
    category: 'board',
    label: 'Board Review Lesson',
    description: 'Approves or archives a lesson written by an agent this one leads',
    useFor: 'use for approving or archiving a lesson',
    lookAlikes: [{ notFor: 'confirming the change is made', instead: ['mark_lesson_applied'] }],
  },
  mcp__hub__watch: {
    category: 'board',
    label: 'Board Watch',
    description: 'Watches a card or a plan, waking the agent on each status change',
    useFor: 'use for waking on card or plan status changes',
    lookAlikes: [{ notFor: 'agent results', instead: ['wait_for_agents'] }],
  },
  mcp__hub__unwatch: {
    category: 'board',
    label: 'Board Unwatch',
    description: 'Stops watching a card or a plan',
    useFor: 'use for stopping a watch on a card or plan',
    lookAlikes: [],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
