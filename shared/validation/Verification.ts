import * as v from 'valibot';

/*
 * A verifier's verdict on a finished card (server/modules/board/verify.ts): pass, or fail with what
 * it found (Board.ts VerdictSchema is what a verifier session passes to submit_verdict).
 */
export const verdicts = ['pass', 'fail'] as const;

export type Verdict = (typeof verdicts)[number];

/*
 * Whether a verifier run is finished: it gave a verdict, pass or fail. A run that ended without
 * one ('none': it failed, stopped or could not start) or is still going (null) is not finished.
 * The Usage page's one definition: the SQL side builds its condition from `verdicts`
 * (usageStats/sql.ts finishedRun).
 */
export const isFinishedRun = (verdict: Verdict | 'none' | null): verdict is Verdict =>
  verdict !== null && verdict !== 'none';

// One verifier session of a card's verification round (board/verify.ts). verdict is null while the
// session runs, 'none' when it ended without one. agentName is null once the agent is deleted.
export const TaskVerificationViewSchema = v.object({
  id: v.number(),
  round: v.number(),
  agentId: v.number(),
  agentName: v.nullable(v.string()),
  lens: v.string(),
  verdict: v.nullable(v.picklist([...verdicts, 'none'])),
  findings: v.array(v.string()),
  createdAt: v.string(),
  decidedAt: v.nullable(v.string()),
});

export type TaskVerificationView = v.InferOutput<typeof TaskVerificationViewSchema>;
