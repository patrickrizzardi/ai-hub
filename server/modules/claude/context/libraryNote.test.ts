import { describe, expect, test } from 'bun:test';
import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';
import {
  libraryItems,
  libraryNote,
  toDelivered,
  withLibraryNote,
  withoutLibraryNote,
} from './libraryNote';
import type { LibrarySources } from './libraryNote';

/*
 * Tier: High (what the agent is told of its own instructions is data integrity: a change it is
 * never told runs it on text the owner removed, and a change it is told twice or wrongly misleads
 * it). One table of the changes between what a session was told and the library now, a row each,
 * and the cut-off of the note from a stored message. Each row catches a different way the diff goes
 * wrong; a row names the change it is. Twelve rows where a High-tier unit gets about eight, justified:
 * the item kinds (definition, rule, runbook, org text) times added, changed and removed are twelve
 * different branches of one function, and the note is the only record of what the agent was told.
 */

const rule = (id: number, name: string, content: string, by = 'ALWAYS') => ({
  id,
  name,
  content,
  trigger: { by } as never,
});
const runbook = (id: number, name: string, description: string) => ({ id, name, description });
const block = (kind: string, title: string, text: string): LineContextBlock => ({
  kind,
  title,
  text,
  tokens: null,
});

const base: LibrarySources = {
  definition: 'You are Helper.',
  rules: [rule(1, 'Zeta', 'Be zeta.'), rule(2, 'Alpha', 'Be alpha.')],
  runbooks: [runbook(1, 'Deploy', 'How we ship')],
  lineContext: [block('delegate', 'You can dispatch', 'Worker (agentId 5)')],
  notes: [],
};

const told = toDelivered(libraryItems(base));
const noteFor = (change: Partial<LibrarySources>): string | null =>
  libraryNote(told, libraryItems({ ...base, ...change }));

const cases: Array<[string, Partial<LibrarySources>, Array<string>, Array<string>]> = [
  ['nothing changed', {}, [], []],
  [
    'the definition changed',
    { definition: 'You are Helper, edited.' },
    ['Your definition now reads:\nYou are Helper, edited.'],
    [],
  ],
  [
    'a rule is edited',
    { rules: [rule(1, 'Zeta', 'Be zeta, more.'), rule(2, 'Alpha', 'Be alpha.')] },
    ['Rule "Zeta" now reads:\n### Zeta\n\nBe zeta, more.'],
    ['Be alpha.'],
  ],
  [
    'a rule is renamed with the same content',
    { rules: [rule(1, 'Omega', 'Be zeta.'), rule(2, 'Alpha', 'Be alpha.')] },
    ['Rule "Omega" now reads:'],
    [],
  ],
  [
    'a rule is added',
    { rules: [...base.rules, rule(3, 'Late', 'Rhyme.')] },
    ['New rule "Late":\n### Late\n\nRhyme.'],
    [],
  ],
  [
    'a rule is removed',
    { rules: [rule(2, 'Alpha', 'Be alpha.')] },
    ['No longer apply, ignore them: rule "Zeta".'],
    [],
  ],
  [
    'a rule stops being ALWAYS',
    { rules: [rule(1, 'Zeta', 'Be zeta.', 'RELEVANCE'), rule(2, 'Alpha', 'Be alpha.')] },
    ['No longer apply, ignore them: rule "Zeta".'],
    ['Be zeta.'],
  ],
  [
    'a runbook line changes',
    { runbooks: [runbook(1, 'Deploy', 'How we ship it')] },
    ['Runbook "Deploy" now has this line in your runbook list:\n- **Deploy**: How we ship it'],
    [],
  ],
  [
    'a runbook is added and one removed, with a rule removed too',
    { runbooks: [runbook(2, 'Backup', 'Nightly')], rules: [rule(2, 'Alpha', 'Be alpha.')] },
    [
      'New runbook "Backup", added to your runbook list:\n- **Backup**: Nightly',
      'No longer apply, ignore them: rule "Zeta"; runbook "Deploy".',
    ],
    [],
  ],
  [
    'an org chart block changes, and another is added',
    {
      lineContext: [
        block('delegate', 'You can dispatch', 'Worker (agentId 5), Scout (agentId 6)'),
        block('consult', 'You can consult', 'Reviewer (agentId 7)'),
      ],
    },
    [
      'Your org chart text "You can dispatch" now reads:\nWorker (agentId 5), Scout (agentId 6)',
      'New org chart text "You can consult":\nReviewer (agentId 7)',
    ],
    [],
  ],
  [
    'an org chart block goes',
    { lineContext: [] },
    ['No longer apply, ignore them: org chart text "You can dispatch".'],
    [],
  ],
  [
    'a rule listed before another is edited, and the order stays the library order',
    {
      rules: [rule(2, 'Alpha', 'Be alpha, more.'), rule(1, 'Zeta', 'Be zeta, more.')],
    },
    ['Rule "Alpha" now reads:', 'Rule "Zeta" now reads:'],
    [],
  ],
];

describe('the library note', () => {
  test.each(cases)('%s', (_name, change, contains, absent) => {
    const note = noteFor(change);
    if (contains.length === 0 && absent.length === 0) {
      expect(note).toBeNull();
      return;
    }
    expect(note?.startsWith('<library-update>\nThe hub changed your instructions')).toBe(true);
    expect(note?.endsWith('\n</library-update>')).toBe(true);
    for (const text of contains) expect(note).toContain(text);
    for (const text of absent) expect(note).not.toContain(text);
    // sections come in the library's order: Alpha before Zeta whatever order the rows came in
    const at = (text: string): number => note?.indexOf(text) ?? -1;
    if (contains.length === 2 && contains[0]?.startsWith('Rule "Alpha"')) {
      expect(at('Rule "Alpha"')).toBeLessThan(at('Rule "Zeta"'));
    }
  });

  test('a message with the note is cut back to what was written, rules block or not', () => {
    const note = noteFor({ definition: 'You are Helper, edited.' }) ?? '';
    const plain = withLibraryNote('fix the login', note);
    expect(withoutLibraryNote(plain)).toEqual({ text: 'fix the login', noteAdded: true });
    expect(withoutLibraryNote('fix the login')).toEqual({
      text: 'fix the login',
      noteAdded: false,
    });
    // words that merely mention the tag, with no note at the end, are the user's own
    expect(withoutLibraryNote('what is <library-update> for?').noteAdded).toBe(false);
  });
});
