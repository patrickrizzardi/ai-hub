import type {
  AgentUsageRow,
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
} from '@shared/validation/UsageStats';
import { isFinishedRun } from '@shared/validation/Verification';

import type { StatusChip } from './format';
import { taskStatusChip, verificationChip } from './format';

export type LineAgent = Pick<AgentUsageRow, 'model' | 'effort'>;

export interface ExpansionLine {
  readonly key: string;
  readonly depth: number;
  readonly name: string;
  readonly agent: LineAgent | null;
  readonly note: string | null;
  readonly chip: StatusChip | null;
  readonly findings: ReadonlyArray<string>;
  readonly tokens: number;
  readonly secs: number;
}

export interface ExpansionSection {
  readonly head: string | null;
  readonly lines: Array<ExpansionLine>;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const noAgent = 'No agent';

const agentOf = (
  model: LineAgent['model'] | null,
  effort: LineAgent['effort'] | null,
): LineAgent | null => (model === null || effort === null ? null : { model, effort });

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
        findings: isFinishedRun(run.verdict) ? run.findings : [],
        tokens: run.tokens,
        secs: run.secs,
      })),
    });
  }
  return sections;
};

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
