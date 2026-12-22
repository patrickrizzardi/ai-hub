import type { DoorVerdictKind, DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import type { MergeApproval } from '../../../shared/validation/Project';

export const proofMarker = (projectId: number, prNumber: number): string =>
  `<!-- ai-hub:pr-proof project=${projectId} pr=${prNumber} -->`;

const VERDICT_TEXT: Record<DoorVerdictKind, string> = {
  wouldAutoMerge: 'Would auto-merge, a two-way door',
  needsChief: 'Needs Chief, a one-way door',
  noProof: 'No proof yet',
  notReady: 'Waiting: project not ready',
};

const NEVER_ASK_VERDICT_TEXT: Record<DoorVerdictKind, string> = {
  ...VERDICT_TEXT,
  needsChief: 'One-way door, merges itself: the merge switch is never ask',
};

const verdictTextOf = (verdict: DoorVerdictKind, merge: MergeApproval): string =>
  (merge === 'never' ? NEVER_ASK_VERDICT_TEXT : VERDICT_TEXT)[verdict];

const REASONS_SHOWN = 10;
const REASON_CHARS = 300;

const MARKDOWN_PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?[\\\]^_`{|}~]/gu;

export const quoteUntrusted = (text: string): string =>
  (text.length > REASON_CHARS ? `${text.slice(0, REASON_CHARS)}…` : text)
    .replaceAll(/\s+/gu, ' ')
    .replaceAll(MARKDOWN_PUNCTUATION, (punctuation) => `\\${punctuation}`)
    .replaceAll('@', '@​');

const waivedLines = (waivedKinds: DoorVerdictView['waivedKinds']): Array<string> =>
  waivedKinds.length === 0
    ? []
    : [
        '',
        '**Waived by Chief (not passed, not n/a: no check ran for these kinds):**',
        ...waivedKinds.map((kind) => `- ${kind.id} waived: ${quoteUntrusted(kind.reason)}`),
      ];

const ciLine = (ci: NonNullable<DoorVerdictView['ci']>): string => {
  const failed = ci.checks.filter((check) => check.verdict === 'fail').length;
  const pending = ci.checks.filter((check) => check.verdict === 'pending').length + ci.running;
  return `CI: ${ci.checks.length} checks, ${failed} failed, ${pending} not finished.`;
};

// What the comment says for one head; the same verdict at the same head renders the same text.
export const renderProofComment = (
  view: DoorVerdictView,
  pageUrl: string,
  merge: MergeApproval,
): string => {
  const shown = view.reasons.slice(0, REASONS_SHOWN);
  const hidden = view.reasons.length - shown.length;
  return [
    proofMarker(view.projectId, view.prNumber),
    `**Proof page:** ${pageUrl}`,
    '',
    `**Door verdict: ${verdictTextOf(view.verdict, merge)}** at head \`${view.headSha}\``,
    '',
    ...shown.map((reason) => `- ${quoteUntrusted(reason.text)}`),
    ...(hidden > 0 ? [`- …and ${hidden} more on the proof page`] : []),
    ...waivedLines(view.waivedKinds),
    ...(view.ci === null ? [] : ['', ciLine(view.ci)]),
    '',
    '_The hub holds the merge until every front-end path this pull request touches is driven at this head. It edits this comment when the head changes._',
  ].join('\n');
};

export const bodyHash = (body: string): string =>
  new Bun.CryptoHasher('sha256').update(body).digest('hex');
