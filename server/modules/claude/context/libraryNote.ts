import { createHash } from 'node:crypto';
import { renderPromptHeader, renderPromptRule } from '../../library/promptText';
import type { NoteAttributes } from '../../../../shared/validation/Note';
import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { RunbookAttributes } from '../../../../shared/validation/Runbook';
import type { LibraryItem } from '../../../../shared/validation/Session';
import { escapePromptText, renderPromptNoteHeader } from '../../notes/promptText';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';
import { lineBlockBody } from './lineBlockBody';
import { compareNotes } from './noteIndex';

/*
 * What the agent is told when its library changes after its session started.
 *
 * The CLI keeps the system prompt a session started with and replays it on every resume, ignoring
 * the one the hub builds for later turns (checked on a live session: git log --grep='frozen at its
 * first turn'). So an edit to the definition, an ALWAYS rule, a runbook's line or the org chart
 * text cannot reach a running session through its system prompt. It reaches it as a note on the
 * next message instead, the way a relevance rule does (relevanceRules.ts): appended after the
 * user's words, which leaves the cached prefix untouched. A model follows the note over the older
 * prompt text, adding an item, changing one and removing one alike (git log --grep='follows a hub
 * note').
 *
 * The library is the list of items the prompt is made of, one per piece of text the owner edits:
 *  - agent: the definition, as written
 *  - rule:<id>: each ALWAYS rule as renderPromptRule writes it, which is what the prompt holds
 *  - runbook:<id>: each runbook's one line as renderPromptHeader writes it; its body is never sent
 *  - line:<kind>: each block of the hub's text about the agent's org chart lines
 *  - note:<id>: each always-on note in the session's audience as renderPromptNoteHeader writes it, escaped (title
 *    and when to read it, never the body), whichever section of the prompt it sits in
 * in that order, rules and runbooks by name, notes by title. A note created, edited, archived or
 * expired after the session began, or one the agent's roles or project no longer bring into its
 * audience, is an item that was added, changed or went; the audience is read when the library is
 * (notes/audience.ts), so the note only ever names notes the session's own agent may see. A GLOB or RELEVANCE rule is not an item: it reaches the
 * conversation when it is triggered, once per session (globRules.ts, relevanceRules.ts).
 *
 * What a session was told is stored as each item's key, name and a hash of its name and text, never
 * the text (sessions.deliveredLibrary, migration 58): enough to say when an item changed, was added
 * or went, which is all the note needs of the past. The note quotes the current text of what
 * changed and names what no longer applies.
 */

export interface CurrentLibraryItem extends LibraryItem {
  readonly text: string;
}

const hashOf = (name: string, text: string): string =>
  createHash('sha256').update(name).update('\0').update(text).digest('hex');

const item = (
  key: string,
  kind: LibraryItem['kind'],
  name: string,
  text: string,
): CurrentLibraryItem => ({ key, kind, name, text, hash: hashOf(name, text) });

// plain string order, not localeCompare: what is sent must not depend on the locale
const byName = <T extends { name: string }>(items: Array<T>): Array<T> =>
  [...items].sort((a, b) => (a.name < b.name ? -1 : 1));

export interface LibrarySources {
  definition: string;
  // every rule the agent has, of any trigger; only the ALWAYS ones are items
  rules: Array<Pick<RuleAttributes, 'id' | 'name' | 'content' | 'trigger'>>;
  runbooks: Array<Pick<RunbookAttributes, 'id' | 'name' | 'description'>>;
  lineContext: Array<LineContextBlock>;
  // the ALWAYS notes in the session's audience; other triggers are not items
  notes: Array<Pick<NoteAttributes, 'id' | 'title' | 'readWhen' | 'trigger'>>;
}

// The library as it stands: the items, with the text of each, in the order the prompt lists them.
export const libraryItems = ({
  definition,
  rules,
  runbooks,
  lineContext,
  notes,
}: LibrarySources): Array<CurrentLibraryItem> => [
  item('agent', 'agent', 'definition', definition),
  ...byName(rules.filter((rule) => rule.trigger.by === triggerBy.ALWAYS)).map((rule) =>
    item(`rule:${rule.id}`, 'rule', rule.name, renderPromptRule(rule)),
  ),
  ...byName(runbooks).map((runbook) =>
    item(`runbook:${runbook.id}`, 'runbook', runbook.name, renderPromptHeader(runbook)),
  ),
  ...lineContext.map((block) =>
    item(`line:${block.kind}`, 'line', block.title, lineBlockBody(block)),
  ),
  ...[...notes]
    .filter((note) => note.trigger === 'ALWAYS')
    .sort(compareNotes)
    .map((note) => item(`note:${note.id}`, 'note', note.title, renderPromptNoteHeader(note))),
];

// What a session records of the library it was told: the items without their text.
export const toDelivered = (items: ReadonlyArray<CurrentLibraryItem>): Array<LibraryItem> =>
  items.map(({ key, kind, name, hash }) => ({ key, kind, name, hash }));

const LEAD =
  'The hub changed your instructions since this conversation began. What follows replaces the older text of the same item in your system prompt. Follow it instead of the older text.';

const OPEN = `<${PROMPT_TAGS.libraryUpdate}>\n${LEAD}`;
const CLOSE = `</${PROMPT_TAGS.libraryUpdate}>`;

const quoted = (name: string): string => `"${name}"`;

// A note's title is the owner's or another agent's text: escaped, so it cannot close `library-update`.
const quotedNote = (title: string): string => quoted(escapePromptText(title));

// The sentence that introduces a changed or added item's current text.
const heading = ({ kind, name }: CurrentLibraryItem, existed: boolean): string => {
  switch (kind) {
    case 'agent':
      return 'Your definition now reads:';
    case 'rule':
      return existed ? `Rule ${quoted(name)} now reads:` : `New rule ${quoted(name)}:`;
    case 'runbook':
      return existed
        ? `Runbook ${quoted(name)} now has this line in your runbook list:`
        : `New runbook ${quoted(name)}, added to your runbook list:`;
    case 'line':
      return existed
        ? `Your org chart text ${quoted(name)} now reads:`
        : `New org chart text ${quoted(name)}:`;
    case 'note':
      return existed
        ? `Note ${quotedNote(name)} now has this line in your notes:`
        : `New note ${quotedNote(name)}, added to your notes (only its title and when to read it are given):`;
    default:
      return assertNever(kind);
  }
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled library item kind: ${String(value)}`);
};

const noLongerApplies = ({ kind, name }: LibraryItem): string => {
  switch (kind) {
    case 'rule':
      return `rule ${quoted(name)}`;
    case 'runbook':
      return `runbook ${quoted(name)}`;
    case 'line':
      return `org chart text ${quoted(name)}`;
    case 'note':
      return `note ${quotedNote(name)}`;
    // the definition is never removed: an agent always has one
    case 'agent':
      return 'your definition';
    default:
      return assertNever(kind);
  }
};

/*
 * The note for what changed between what the session was told and the library now, or null when
 * nothing differs. An item changed when its hash differs (its name is part of the hash), is added
 * when its key was not told, and no longer applies when its key is told and no longer in the
 * library. Changed and added items come in the library's order with their whole current text;
 * those that no longer apply close the note on one line.
 */
export const libraryNote = (
  told: ReadonlyArray<LibraryItem>,
  now: ReadonlyArray<CurrentLibraryItem>,
): string | null => {
  const before = new Map(told.map((entry) => [entry.key, entry]));
  const sections = now
    .filter((entry) => before.get(entry.key)?.hash !== entry.hash)
    .map((entry) => `${heading(entry, before.has(entry.key))}\n${entry.text}`);
  const current = new Set(now.map((entry) => entry.key));
  const gone = told.filter((entry) => !current.has(entry.key)).map(noLongerApplies);
  if (gone.length > 0) sections.push(`No longer apply, ignore them: ${gone.join('; ')}.`);
  if (sections.length === 0) return null;
  return [OPEN, ...sections, CLOSE].join('\n\n');
};

// The message the agent receives: the text as it already is (the user's words and any rules block),
// then the note.
export const withLibraryNote = (text: string, note: string): string => `${text}\n\n${note}`;

// The text out of a message withLibraryNote built, and whether a note was cut off: the note is the
// hub's, so a history view must not show it as something the user wrote. Text that does not end in
// a note is returned as it is.
export const withoutLibraryNote = (text: string): { text: string; noteAdded: boolean } => {
  const start = text.lastIndexOf(`\n\n${OPEN}\n\n`);
  if (start === -1 || !text.endsWith(`\n\n${CLOSE}`)) return { text, noteAdded: false };
  return { text: text.slice(0, start), noteAdded: true };
};
