import { describe, expect, test } from 'bun:test';

import { markChanges, readConflict, resolveConflict } from './conflict';
import { emptyDraft } from './draft';
import type { NoteDraft } from './draft';

const base: NoteDraft = {
  ...emptyDraft(1),
  title: 'Proxy',
  readWhenText: 'a call 404s',
  body: 'Strip the prefix.',
  trigger: 'ALWAYS',
};

// Bug: a conflict silently drops what the owner typed (Theirs wins by default), asks about fields
// nobody else touched, or lets the other side's change to a field the owner left alone be lost on
// save. Tier: High (a state machine over the owner's unsaved text; plan #14 decided Yours is the
// default).
describe('a version conflict', () => {
  const yours: NoteDraft = {
    ...base,
    readWhenText: 'a call 404s in the build',
    body: 'Strip the prefix, then retry.',
    trigger: 'RELEVANCE',
  };
  const theirs: NoteDraft = {
    ...base,
    readWhenText: 'a call 404s in vite dev',
    body: 'Fixed for /api/notes.',
    title: 'Proxy strips /api',
  };

  test('only fields both sides changed to different values need a pick', () => {
    expect(readConflict(base, yours, theirs)).toEqual({
      clashing: ['readWhen', 'body'],
      theirsOnly: ['title'],
      yoursOnly: ['trigger'],
    });
  });

  test('both sides changing a field to the same value is no conflict', () => {
    expect(
      readConflict(base, { ...base, title: 'Same' }, { ...base, title: 'Same' }).clashing,
    ).toEqual([]);
  });

  test('without a pick every clashing field keeps Yours, and their other changes still arrive', () => {
    const merged = resolveConflict(base, yours, theirs, {});
    expect(merged.readWhenText).toBe(yours.readWhenText);
    expect(merged.body).toBe(yours.body);
    expect(merged.trigger).toBe('RELEVANCE');
    expect(merged.title).toBe('Proxy strips /api');
  });

  test('a Theirs pick replaces that field only', () => {
    const merged = resolveConflict(base, yours, theirs, { body: 'theirs' });
    expect(merged.body).toBe(theirs.body);
    expect(merged.readWhenText).toBe(yours.readWhenText);
  });

  test('sharing is compared as the share and its roles together', () => {
    const roleMine = { ...base, share: 'role' as const, roleIds: [1] };
    const roleTheirs = { ...base, share: 'role' as const, roleIds: [2] };
    expect(readConflict(base, roleMine, roleTheirs).clashing).toEqual(['sharing']);
  });
});

// Bug: the Yours/Theirs panes mark the wrong words, so the owner picks blind. Tier: Medium (display
// of a diff).
test('markChanges marks only the words the other text lacks', () => {
  expect(markChanges('an API call works in dev but 404s', 'an API call works but 404s')).toEqual([
    { text: 'an API call works ', changed: false },
    { text: 'in dev', changed: true },
    { text: ' but 404s', changed: false },
  ]);
});
