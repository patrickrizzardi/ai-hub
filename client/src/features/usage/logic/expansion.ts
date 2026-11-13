import type {
  AgentUsageRow,
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
} from '@shared/validation/UsageStats';
import { isFinishedRun } from '@shared/validation/Verification';

import type { StatusChip } from './format';
import { taskStatusChip, verificationChip } from './format';

/*
 * What a row opens into (docs/mockups/usage.html, `subLines`): a chat's dispatch tree, a task's
 * worker and then its verifiers round by round, a plan's chats and then its tasks. The details
 * arrive as the server shapes them (shared/validation/UsageStats.ts); these builders turn each into
 * the same lines, so the table and the phone's cards draw one thing.
 */

/** The agent a line is, for its model chip; null for a line that is not one agent run. */
export type LineAgent = Pick<AgentUsageRow, 'model' | 'effort'>;

export interface ExpansionLine {
  readonly key: string;
  /** How far in the tree the line sits: 0 is the top. */
  readonly depth: number;
  readonly name: string;
  readonly agent: LineAgent | null;
  /** A faint word after the name: the card it worked on, how many rounds one session carried. */
  readonly note: string | null;
  readonly chip: StatusChip | null;
  /** What a verifier reported in this round, one finding each; drawn under the line, never in a tooltip. */
  readonly findings: ReadonlyArray<string>;
  readonly tokens: number;
  readonly secs: number;
}

export interface ExpansionSection {
  /** The small heading over the lines; null for a list with no heading. */
  readonly head: string | null;
  readonly lines: Array<ExpansionLine>;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Names an agent that has since been deleted, or a session of none. */
const noAgent = 'No agent';

const agentOf = (
  model: LineAgent['model'] | null,
  effort: LineAgent['effort'] | null,
): LineAgent | null => (model === null || effort === null ? null : { model, effort });

/**
 * A chat's dispatch tree. The server walks it depth first with each session's depth, so the lines
 * keep its order; a session whose parent did not run in the range sits at depth 1, under the root.
 */
export const chatSections = (detail: ChatUsageDetail): Array<ExpansionSection> => [
  {
    head: null,
    lines: detail.lines.map((line) => {
      const task =
        line.task === null
          ? null
          : `${line.task.title}${line.verification === null ? '' : `, round ${line.verification.round}`}`;
      return {
        key: line.sessionId,
        depth: line.depth,
        name: line.agentName ?? noAgent,
        agent: agentOf(line.model, line.effort),
        note: task,
        chip: verificationChip(
          line.live,
          line.verification?.verdict ?? null,
          line.verification?.findings ?? 0,
        ),
        findings: [],
        tokens: line.tokens,
        secs: line.secs,
      };
    }),
  },
];

/**
 * A task's worker, then one section per verification round, oldest first. `rounds` is the row's:
 * a worker that is the only one is said to carry every round in one session.
 */
export const taskSections = (detail: TaskUsageDetail, rounds: number): Array<ExpansionSection> => {
  const sections: Array<ExpansionSection> = [];
  if (detail.workers.length > 0) {
    sections.push({
      head: detail.workers.length === 1 ? 'Worker' : 'Workers',
      lines: detail.workers.map((worker) => ({
        key: worker.sessionId,
        depth: 0,
        name: worker.agentName ?? noAgent,
        agent: agentOf(worker.model, worker.effort),
        note:
          detail.workers.length === 1 && rounds > 0
            ? `one session across ${plural(rounds, 'round')}`
            : null,
        chip: worker.live ? { label: 'Working', tone: 'accent', live: true } : null,
        findings: [],
        tokens: worker.tokens,
        secs: worker.secs,
      })),
    });
  }
  for (const round of detail.rounds) {
    sections.push({
      head: `Round ${round.round}`,
      lines: round.runs.map((run) => ({
        key: run.sessionId,
        depth: 0,
        name: run.agentName ?? noAgent,
        agent: agentOf(run.model, run.effort),
        note: null,
        chip: verificationChip(run.live, run.verdict, run.findings.length),
        // The verifier's own words, shown under the line so a keyboard, a screen reader and a touch
        // reach them. A run with no verdict records why it ended there, which is not a finding.
        findings: isFinishedRun(run.verdict) ? run.findings : [],
        tokens: run.tokens,
        secs: run.secs,
      })),
    });
  }
  return sections;
};

/** A plan's planning chats, then its tasks (a task that is done shows no chip). */
export const planSections = (detail: PlanUsageDetail): Array<ExpansionSection> => {
  const sections: Array<ExpansionSection> = [];
  if (detail.chats.length > 0) {
    sections.push({
      head: 'Its chats',
      lines: detail.chats.map((chat) => ({
        key: chat.sessionId,
        depth: 0,
        name: chat.name,
        agent: null,
        note: chat.sequence === null ? 'planning' : `${chat.sequence} planning`,
        chip: null,
        findings: [],
        tokens: chat.tokens,
        secs: chat.secs,
      })),
    });
  }
  if (detail.tasks.length > 0) {
    sections.push({
      head: 'Tasks',
      lines: detail.tasks.map((task) => ({
        key: String(task.id),
        depth: 0,
        name: task.title,
        agent: null,
        note: task.rounds > 0 ? plural(task.rounds, 'round') : null,
        chip: task.status === 'done' ? null : taskStatusChip(task.status, task.blockedBy),
        findings: [],
        tokens: task.tokens,
        secs: task.secs,
      })),
    });
  }
  return sections;
};
