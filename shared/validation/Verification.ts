import * as v from 'valibot';

/*
 * A verifier's verdict on a finished card (server/modules/board/verify.ts): pass, or fail with what
 * it found (Board.ts VerdictSchema is what a verifier session passes to submit_verdict).
 */
export const verdicts = ['pass', 'fail'] as const;

export type Verdict = (typeof verdicts)[number];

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
