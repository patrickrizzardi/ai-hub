/*
 * What an agent is told about text the owner reads. The client shows it through its one markdown
 * renderer (client/src/components/ui/Markdown.tsx): task notes, a blocked card's reason (the
 * Approve request included), a plan's paragraphs and body, the body of a pull request or issue that
 * waits for approval, the question of an ask_user_question card (its options and the owner's answer
 * too, inline), and what a planning session writes for the owner's read-back, approach pick and
 * draft. The four properties are the owner's own: concise with nothing lost, worded for clarity,
 * ordered for readability, structured for readability. Shared by the descriptions of the tools that
 * write those fields and by the questions a planning session asks its planner.
 */

// Patrick's four properties, in his words, each with a gloss that can be checked. The one place
// the wording lives: the system prompt's writing block, the tool texts and the planner's questions
// all build on it.
export const OWNER_PROPERTIES: ReadonlyArray<readonly [name: string, gloss: string]> = [
  [
    'Concise with nothing lost',
    'compress the wording, never drop a fact, number, condition or decision',
  ],
  ['Worded for clarity', 'plain words, name the thing, one meaning per sentence'],
  ['Ordered for readability', 'the answer, decision or ask first, then the reasons, then detail'],
  [
    'Structured for readability',
    'one idea per paragraph, none over about four sentences; parallel facts as a list or table; headings past about 40 lines',
  ],
];

// What each piece of the markdown kit is for.
export const OWNER_KIT =
  'headings for sections to jump between, a blockquote for a quoted line or caveat, a fenced code block for commands, paths and exact strings, bold for the one thing a skimmer must not miss, italics for a term, a table for options compared on the same axes';

// What the owner's screen does not do.
export const OWNER_NOT =
  'No underline and no raw HTML. An image in the markdown is not loaded: show one with share_image, which puts it in the session chat, not inside this text.';

// The four by name, as they open a sentence.
const FOUR_NAMES = OWNER_PROPERTIES.map(([name]) => name.toLowerCase()).join(', ');

// For a tool's description: how the text is shown, then the same four properties with their
// glosses that the system prompt's writing block gives every agent (what each part of the kit is
// for is left to that block).
export const OWNER_MARKDOWN = `Write for the owner, who reads it rendered as markdown (headings, bold, italics, lists, tables, blockquotes, code blocks, links). ${OWNER_NOT} ${OWNER_PROPERTIES.map(([name, gloss]) => `${name}: ${gloss}.`).join(' ')}`;

// For a field's `describe`: the same four by name, in one sentence.
export const OWNER_MARKDOWN_FIELD = `Markdown the owner reads rendered (no underline; show an image with share_image, not here): ${FOUR_NAMES}; the answer, decision or ask first, short paragraphs, lists for parallel facts, code blocks for commands and paths`;

// For text the owner reads as typed, with no markdown (the plan viewer's reading of the intent and
// its questions): the four properties without the kit.
export const OWNER_PLAIN_FIELD = `Plain text with no markdown marks, because the plan viewer shows it as typed: ${FOUR_NAMES}; the answer or the choice first, one idea to a paragraph`;

// Where a plan is written (its paragraphs and body): the shape the owner scans.
export const PLAN_SHAPE =
  'Shape a plan for the owner: the decision or verdict first; a heading per section (a paragraph sits under its section heading already, so it needs none of its own); steps as a numbered list; exit criteria as a bullet list; risks as a table with the risk, how likely, and what you do about it.';

// For text that asks the owner to decide.
export const OWNER_ASK =
  'For an ask or approval request, state what is being decided first, then list the options with the recommended one first.';
