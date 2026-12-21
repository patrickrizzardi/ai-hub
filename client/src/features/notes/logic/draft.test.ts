import { describe, expect, test } from 'bun:test';

import { aNote } from '../testFixtures';
import {
  draftFromNote,
  emptyDraft,
  issuesToErrors,
  prepareCreate,
  prepareUpdate,
  readWhenLength,
  readWhenLine,
  readWhenTextOf,
  validateDraft,
  withoutPrefix,
} from './draft';

const filled = {
  ...emptyDraft(1),
  title: 'A title',
  readWhenText: 'a build fails',
  body: 'Do this.',
};

// Bug: the fixed "Read when" prefix is doubled by a paste or lost on open, the 300-character
// counter leaves the two prefix words out (the hub then refuses a line the form allowed), or a bare
// "Read when" passes the client. Tier: High (validator and the contract with the hub's schema).
describe('the Read when line', () => {
  test('the stored line opens without its prefix and is sent back with it', () => {
    expect(readWhenTextOf('Read when a page flashes blank')).toBe('a page flashes blank');
    expect(readWhenLine({ readWhenText: ' a page flashes blank ' })).toBe(
      'Read when a page flashes blank',
    );
  });

  test('pasted text that brings its own "Read when" loses the duplicate', () => {
    expect(withoutPrefix('Read when a test fails')).toBe('a test fails');
    expect(withoutPrefix('read WHEN a test fails')).toBe('a test fails');
    expect(withoutPrefix('a test fails')).toBe('a test fails');
    expect(withoutPrefix('read whenever it fails')).toBe('read whenever it fails');
  });

  test('the counter includes the prefix, and the 300th character is the last allowed', () => {
    expect(readWhenLength({ readWhenText: 'x'.repeat(290) })).toBe(300);
    expect(
      validateDraft({ ...filled, readWhenText: 'x'.repeat(290) }, 'create').readWhen,
    ).toBeUndefined();
    expect(
      validateDraft({ ...filled, readWhenText: 'x'.repeat(291) }, 'create').readWhen,
    ).toContain('Shorten it by 1');
  });

  test.each(['', '   '])('a bare "Read when" (%j) is an error', (readWhenText) => {
    expect(validateDraft({ ...filled, readWhenText }, 'create').readWhen).toContain(
      'Finish the line',
    );
  });
});

// Bug: a form sends what the hub would refuse, or sends more than it should (a role list on a
// private note, an expiry moved to another time of the same day on every save). Tier: High
// (validation and the request contract).
describe('validating and preparing a draft', () => {
  test('create needs an agent, a title of 1 to 80 characters, a Read when line and a body', () => {
    const errors = validateDraft(emptyDraft(), 'create');
    expect(Object.keys(errors).sort()).toEqual(['agentId', 'body', 'readWhen', 'title']);
    expect(validateDraft({ ...filled, title: 'x'.repeat(80) }, 'create').title).toBeUndefined();
    expect(validateDraft({ ...filled, title: 'x'.repeat(81) }, 'create').title).toContain(
      'Shorten it by 1',
    );
  });

  test('edit does not ask for an agent, and a role share needs a role', () => {
    expect(validateDraft({ ...filled, agentId: null }, 'edit')).toEqual({});
    expect(validateDraft({ ...filled, share: 'role' }, 'edit').roleIds).toBeDefined();
  });

  test('a create request carries the whole line, and no roles unless shared by role', () => {
    const prepared = prepareCreate({ ...filled, roleIds: [4], trigger: 'ALWAYS' });
    expect(prepared).toEqual({
      ok: true,
      body: {
        agentId: 1,
        title: 'A title',
        readWhen: 'Read when a build fails',
        body: 'Do this.',
        trigger: 'ALWAYS',
        projectIds: [],
        expiresAt: null,
        share: 'none',
        roleIds: [],
      },
    });
  });

  test('a save leaves the expiry out unless it changed, and names the version it is made from', () => {
    const note = aNote({ version: 3, expiresAt: '2026-11-30T09:30:00.000Z' });
    const unchanged = prepareUpdate(draftFromNote(note), note, 3);
    expect(unchanged.ok && 'expiresAt' in unchanged.body).toBe(false);
    expect(unchanged.ok && unchanged.body.version).toBe(3);
    const cleared = prepareUpdate({ ...draftFromNote(note), expiresOn: '' }, note, 4);
    expect(cleared.ok && cleared.body.expiresAt).toBeNull();
  });

  test('a refusal from the hub lands under the field it names', () => {
    expect(
      issuesToErrors([
        { path: 'projectIds', message: 'No such project' },
        { path: 'x', message: 'ignored' },
      ]),
    ).toEqual({
      projectIds: 'No such project',
    });
  });
});
