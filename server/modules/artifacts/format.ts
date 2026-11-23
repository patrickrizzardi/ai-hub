import type { ArtifactMarkView, MarkShape } from '../../../shared/validation/Artifact';

/*
 * The text forms of an artifact: its link, the id read back out of a link, and the marks as the
 * structured text an agent reads. The one formatter is used by artifact_read and by the owner's
 * chat message that carries an artifact (artifacts/send.ts), so an agent sees a mark the same way
 * however it reaches it.
 */

// No hub base URL setting exists, so the link is the path; the viewer is the client's route.
export const artifactLink = (artifactId: string): string => `/artifacts/${artifactId}`;

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BARE_ID = new RegExp(`^${UUID_PATTERN}$`, 'i');
const LINK_ID = new RegExp(`(?:^|/)artifacts/(${UUID_PATTERN})/?(?:[?#].*)?$`, 'i');

/*
 * The artifact id a tool was given: a bare id, or a link ending /artifacts/<id> (the path, or the
 * path after a host, with an optional query or fragment). Lowercased, since ids are stored so.
 * Null for anything else. O(n) time over the text, O(1) memory.
 */
export const artifactIdOf = (reference: string): string | null => {
  const text = reference.trim();
  // a link or an id is one word; a sentence that mentions one is not a reference
  if (/\s/.test(text)) return null;
  if (BARE_ID.test(text)) return text.toLowerCase();
  const found = LINK_ID.exec(text);
  return found?.[1]?.toLowerCase() ?? null;
};

const BOARD_LINK_ID = new RegExp(`(?:^|/)artifacts/boards/(${UUID_PATTERN})/?(?:[?#].*)?$`, 'i');

/*
 * The board id a tool was given: a bare id, or a link ending /artifacts/boards/<id> (the path, or
 * the path after a host, with an optional query or fragment). Lowercased. Null for anything else.
 * O(n) time over the text, O(1) memory.
 */
export const boardIdOf = (reference: string): string | null => {
  const text = reference.trim();
  if (/\s/.test(text)) return null;
  if (BARE_ID.test(text)) return text.toLowerCase();
  return BOARD_LINK_ID.exec(text)?.[1]?.toLowerCase() ?? null;
};

// True for a link to a board (not a bare id, which could be either kind), so artifact_read can
// tell the agent which tool reads it.
export const isBoardLink = (reference: string): boolean => {
  const text = reference.trim();
  return !/\s/.test(text) && BOARD_LINK_ID.test(text);
};

const round = (value: number): number => Math.round(value);

const pointText = (point: { x: number; y: number }): string =>
  `(${round(point.x)},${round(point.y)})`;

// Where a mark is, in the artifact document's pixels: a pin its point, an arrow its tail to its
// head, a circle or freehand stroke the box around its points.
export const shapePlace = (shape: MarkShape): string => {
  const [first] = shape.points;
  const last = shape.points.at(-1);
  if (first === undefined || last === undefined) return 'at (unknown)';
  if (shape.type === 'pin') return `at ${pointText(first)}`;
  if (shape.type === 'arrow') return `from ${pointText(first)} to ${pointText(last)}`;
  const xs = shape.points.map((point) => point.x);
  const ys = shape.points.map((point) => point.y);
  return `at ${pointText({ x: Math.min(...xs), y: Math.min(...ys) })}-${pointText({ x: Math.max(...xs), y: Math.max(...ys) })}`;
};

// A multi-line comment keeps its lines under the "Comment:" label.
const indentContinuation = (text: string): string => text.replaceAll('\n', '\n    ');

export const formatMark = (mark: ArtifactMarkView): string => {
  const lines = [
    `- Mark ${mark.number} (${mark.shape.type}, on version ${mark.version}) ${shapePlace(mark.shape)}`,
  ];
  if (mark.elementSelector !== null && mark.elementSelector !== '') {
    lines.push(`  Element: ${mark.elementSelector}`);
  }
  if (mark.elementSnippet !== null && mark.elementSnippet !== '') {
    lines.push(`  Snippet: ${JSON.stringify(mark.elementSnippet)}`);
  }
  if (mark.comment.trim() !== '') {
    lines.push(`  Comment: ${indentContinuation(mark.comment.trim())}`);
  }
  return lines.join('\n');
};

/*
 * The marks as one block: a header naming the artifact, its link and its latest version, then one
 * entry per mark in the order given. No marks give an empty string, so a caller appends nothing.
 * O(m) time and memory over the marks.
 */
export const formatMarks = (
  artifact: { id: string; title: string; latestVersion: number },
  marks: ReadonlyArray<ArtifactMarkView>,
): string => {
  if (marks.length === 0) return '';
  const header = `[Artifact marks: ${JSON.stringify(artifact.title)} ${artifactLink(artifact.id)}, latest version ${artifact.latestVersion}]`;
  return [header, ...marks.map(formatMark)].join('\n');
};
