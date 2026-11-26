import * as v from 'valibot';

// A claim's evidence is a command and its output, a test list or a finding, so it holds more than
// the criterion it answers (Board.ts ShortTextSchema, which stays the limit of the other fields).
export const CLAIM_EVIDENCE_MAX = 4000;

export const ClaimEvidenceSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(CLAIM_EVIDENCE_MAX),
);
