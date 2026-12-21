import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /artifacts carries each artifact's sharing (modules/artifacts/sharing.ts). Medium tier.
 * Bug caught: a revoked or expired share still listed as shared, an email share counting the same
 * person twice, or public not winning over email, so the Artifacts list's Sharing column and filter
 * show the wrong exposure.
 */

let h: Harness;
const api = '/api/v1';

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

describe('the artifact list sharing', () => {
  test('Medium: lists public, email with its people, and not shared from active shares only', async () => {
    const [{ createArtifact }, { default: ArtifactShare }] = await Promise.all([
      import('../modules/artifacts/artifacts'),
      import('../database/models/ArtifactShare'),
    ]);
    const owner = await h.newUser();
    const make = async (title: string): Promise<string> => {
      const made = await createArtifact(
        { userId: owner, sessionId: null, agentId: null },
        { title, projectId: null, frames: [{ label: 'A', kind: 'markdown', content: '# A' }] },
      );
      if (!made.ok) throw made.error;
      return made.value.artifact.id;
    };
    const share = async (
      artifactId: string,
      access: 'public' | 'email',
      over: { emails?: Array<string>; revokedAt?: Date; expiresAt?: Date } = {},
    ): Promise<void> => {
      await ArtifactShare.create({
        linkId: randomBytes(16).toString('base64url'),
        artifactId,
        userId: owner,
        access,
        emails: over.emails ?? [],
        revokedAt: over.revokedAt ?? null,
        expiresAt: over.expiresAt ?? null,
      });
    };
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 3_600_000);
    const ids = {
      none: await make('none'),
      publicLink: await make('public'),
      emailTwice: await make('email twice'),
      both: await make('both'),
      lapsed: await make('lapsed'),
    };
    await share(ids.publicLink, 'public', { expiresAt: future });
    await share(ids.emailTwice, 'email', { emails: ['a@x.test', 'B@x.test'] });
    await share(ids.emailTwice, 'email', { emails: ['b@x.test', 'c@x.test'] });
    await share(ids.both, 'email', { emails: ['a@x.test'] });
    await share(ids.both, 'public');
    await share(ids.lapsed, 'public', { revokedAt: past });
    await share(ids.lapsed, 'email', { emails: ['a@x.test'], expiresAt: past });

    const list = await h.api(owner, 'GET', `${api}/artifacts`);
    expect(list.status).toBe(200);
    const byId = new Map<string, { sharing: string; sharedWith: number }>(
      list.json.map((row: { id: string; sharing: string; sharedWith: number }) => [row.id, row]),
    );
    const read = (id: string): { sharing: string; sharedWith: number } => {
      const row = byId.get(id);
      if (row === undefined) throw new Error(`Artifact ${id} is not in the list`);
      return { sharing: row.sharing, sharedWith: row.sharedWith };
    };
    expect(read(ids.none)).toEqual({ sharing: 'none', sharedWith: 0 });
    expect(read(ids.publicLink)).toEqual({ sharing: 'public', sharedWith: 0 });
    expect(read(ids.emailTwice)).toEqual({ sharing: 'email', sharedWith: 3 });
    expect(read(ids.both)).toEqual({ sharing: 'public', sharedWith: 0 });
    expect(read(ids.lapsed)).toEqual({ sharing: 'none', sharedWith: 0 });
  });
});
