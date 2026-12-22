import { describe, expect, it } from 'bun:test';

import type { ArtifactShare } from '../api';
import {
  emailsGivenUpOnPublic,
  createBodyOf,
  draftIssues,
  marksChoice,
  patchBodyOf,
  startDraft,
} from './draft';
import { expiresAtOf, toLocalInput } from './expiry';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const DAY_MS = 86_400_000;

const savedShare = (fields: Partial<ArtifactShare> = {}): ArtifactShare => ({
  id: 'share-1',
  artifactId: 'artifact-1',
  linkId: 'Kq7vT2mXo9bR4cLw8eYpZa',
  url: 'https://share.example/s/Kq7vT2mXo9bR4cLw8eYpZa',
  access: 'public',
  emails: [],
  marks: 'hidden',
  pinnedVersion: null,
  publishedVersion: 5,
  lastPublishError: null,
  lastIntakeError: null,
  link: {
    predatesMarks: false,
    missingMarks: [],
    changedMarks: [],
    marksUpTo: null,
    publishedAt: null,
  },
  expiresAt: new Date(NOW + 3 * DAY_MS).toISOString(),
  revokedAt: null,
  status: 'active',
  createdAt: '2026-12-21T11:00:00.000Z',
  updatedAt: '2026-12-21T11:00:00.000Z',
  ...fields,
});

describe('High: what a share form may send', () => {
  it('starts a new share on 7 days with nothing chosen, and refuses to save it until access is chosen', () => {
    const draft = startDraft(null, 5);
    expect(draft).toMatchObject({ access: null, expiry: '7d', pinned: false, pinnedVersion: 5 });
    expect(draftIssues(draft, NOW)).toEqual([
      { field: 'access', message: 'Choose who can open it.' },
    ]);
  });

  it('names the email that is not a full address and asks for at least one email', () => {
    const noEmails = { ...startDraft(null, 1), access: 'email' as const };
    expect(draftIssues(noEmails, NOW)).toEqual([
      { field: 'emails', message: 'Add at least one email address.' },
    ]);
    const bad = { ...noEmails, emails: ['sam@vpm.solutions', 'pat@vpm'] };
    expect(draftIssues(bad, NOW)[0]?.message).toContain('“pat@vpm” isn’t a full email address');
  });

  it('refuses an expiry in the past and one that is not a date', () => {
    const base = { ...startDraft(null, 1), access: 'public' as const, expiry: 'date' as const };
    expect(draftIssues({ ...base, expiryDate: '' }, NOW)[0]?.field).toBe('expiry');
    expect(
      draftIssues({ ...base, expiryDate: toLocalInput(new Date(NOW - DAY_MS).toISOString()) }, NOW),
    ).toEqual([{ field: 'expiry', message: 'Pick a date and time in the future.' }]);
  });

  it('creates a public share that follows the latest with a 7-day expiry, and lower-cases and de-duplicates emails', () => {
    expect(createBodyOf({ ...startDraft(null, 5), access: 'public' }, NOW)).toEqual({
      access: 'public',
      expiresAt: new Date(NOW + 7 * DAY_MS).toISOString(),
    });
    expect(
      createBodyOf(
        {
          ...startDraft(null, 5),
          access: 'email',
          emails: ['Sam@VPM.solutions', 'sam@vpm.solutions'],
          pinned: true,
          pinnedVersion: 3,
          expiry: 'never',
        },
        NOW,
      ),
    ).toEqual({ access: 'email', emails: ['sam@vpm.solutions'], version: 3, expiresAt: null });
  });

  it('sends nothing for an untouched share, so a save never moves its expiry', () => {
    const share = savedShare();
    expect(patchBodyOf(startDraft(share, 5), share, NOW)).toBeNull();
  });

  it('reads a saved expiry that is 7 days after creation as the 7 days choice, and sends nothing for it', () => {
    const createdAt = new Date(NOW).toISOString();
    const share = savedShare({ createdAt, expiresAt: new Date(NOW + 7 * DAY_MS).toISOString() });
    expect(startDraft(share, 5).expiry).toBe('7d');
    expect(patchBodyOf(startDraft(share, 5), share, NOW + 3600_000)).toBeNull();
    expect(patchBodyOf({ ...startDraft(share, 5), expiry: '30d' }, share, NOW)).toEqual({
      expiresAt: new Date(NOW + 30 * DAY_MS).toISOString(),
    });
  });

  it('sends only what changed: a pin, a cleared expiry, new emails on an email share', () => {
    const share = savedShare();
    expect(
      patchBodyOf({ ...startDraft(share, 5), pinned: true, pinnedVersion: 3 }, share, NOW),
    ).toEqual({ version: 3 });
    expect(patchBodyOf({ ...startDraft(share, 5), expiry: 'never' }, share, NOW)).toEqual({
      expiresAt: null,
    });
    const pinned = savedShare({ pinnedVersion: 3 });
    expect(patchBodyOf({ ...startDraft(pinned, 5), pinned: false }, pinned, NOW)).toEqual({
      version: null,
    });
    const email = savedShare({ access: 'email', emails: ['a@b.co'] });
    expect(
      patchBodyOf({ ...startDraft(email, 5), emails: ['a@b.co', 'C@d.co'] }, email, NOW),
    ).toEqual({ emails: ['a@b.co', 'c@d.co'] });
  });
});

describe('High: expiry choices', () => {
  it('counts a relative choice from now and reads never as null', () => {
    expect(expiresAtOf('1d', '', NOW)).toBe(new Date(NOW + DAY_MS).toISOString());
    expect(expiresAtOf('30d', '', NOW)).toBe(new Date(NOW + 30 * DAY_MS).toISOString());
    expect(expiresAtOf('never', '', NOW)).toBeNull();
    expect(expiresAtOf('date', 'not a date', NOW)).toBeUndefined();
  });
});

describe('High: the marks setting', () => {
  it('starts Hidden on a new share and sends marks only when they are not hidden', () => {
    const fresh = { ...startDraft(null, 5), access: 'email' as const, emails: ['a@b.co'] };
    expect(fresh.marks).toBe('hidden');
    expect(createBodyOf(fresh, NOW)).not.toHaveProperty('marks');
    expect(createBodyOf({ ...fresh, ...marksChoice('write') }, NOW)).toMatchObject({
      marks: 'write',
    });
  });

  it('lets add stay chosen when the link is public, and counts the emails that stop mattering', () => {
    const adding = {
      ...startDraft(null, 5),
      access: 'email' as const,
      emails: ['a@b.co', 'C@d.co', 'c@d.co'],
      ...marksChoice('write'),
    };
    expect(emailsGivenUpOnPublic(adding)).toBe(0);
    const made = { ...adding, access: 'public' as const };
    expect(made.marks).toBe('write');
    expect(emailsGivenUpOnPublic(made)).toBe(2);
    expect(emailsGivenUpOnPublic({ ...made, ...marksChoice('read') })).toBe(0);
    expect(createBodyOf(made, NOW)).toMatchObject({ access: 'public', marks: 'write' });
    expect(createBodyOf(made, NOW)).not.toHaveProperty('emails');
  });

  it('patches only a changed marks setting', () => {
    const share = savedShare({ access: 'email', emails: ['a@b.co'], marks: 'read' });
    expect(patchBodyOf(startDraft(share, 5), share, NOW)).toBeNull();
    expect(patchBodyOf({ ...startDraft(share, 5), ...marksChoice('write') }, share, NOW)).toEqual({
      marks: 'write',
    });
  });
});
