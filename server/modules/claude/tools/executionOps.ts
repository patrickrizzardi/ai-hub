import type { TaskView, Understanding, Verdict } from '../../../../shared/validation/Board';
import type { UnderstandingTold } from '../../board/execution';
import type { VerdictOutcome } from '../../board/verify';

/*
 * The ops behind the execution tool's board calls (board/execution.ts, board/verify.ts), part of
 * HubOps (contract.ts): report_understanding, move_task's escalate and submit_verdict.
 */
export interface ExecutionOps {
  // logs a restatement on the card and tells the dispatcher what is unclear (hubBoard.ts)
  taskUnderstanding: (
    request: Understanding & { id: number },
  ) => Promise<{ id: number; title: string; told: UnderstandingTold }>;
  // hands a card blocked on the caller, a lead of its assignee, up to the caller's own lead, or to
  // the owner at the top (board/verify.ts escalateTask)
  taskEscalate: (request: {
    id: number;
    reason: string;
  }) => Promise<{ task: TaskView; to: 'lead' | 'patrick' }>;
  // a verifier session's verdict on the card it was launched for (board/verify.ts submitVerdict)
  taskVerdict: (request: {
    taskId: number;
    verdict: Verdict;
    findings: Array<string>;
  }) => Promise<{ task: TaskView; outcome: VerdictOutcome }>;
}
