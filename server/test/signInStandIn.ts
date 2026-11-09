import { mock } from 'bun:test';
import type { SignInSession } from '../modules/auth/sessions';

/*
 * The harness's sign-in seam (harness.ts has why): hooks/auth.ts swapped for a requireUser that
 * signs in the user an `x-test-user` header names, and refuses with none, the media listener's
 * signedInBy, which signs in the same way, and a liveSessionById
 * (the editor sign-in's check of its hub session) that finds those stand-in sessions live.
 */

const testUserOf = (headers: Record<string, string | undefined>): number | null => {
  const userId = Number(headers['x-test-user']);
  return Number.isInteger(userId) && userId > 0 ? userId : null;
};

// The session the stand-in signs a user in with: one per user, never expiring (the latest Date),
// and with an id no real session has, so no logout closes its websockets.
export const standInSession = (userId: number): SignInSession => ({
  id: -userId,
  userId,
  createdAt: new Date(0),
  expiresAt: new Date(8.64e15),
});

export const standInForSignIn = async (): Promise<void> => {
  await mock.module('../transport/hooks/auth', () => ({
    // the stand-in's sessions (negative ids, standInSession) are live for good; no other is
    liveSessionById: async (id: number): Promise<SignInSession | null> =>
      Promise.resolve(id < 0 ? standInSession(-id) : null),
    // the media listener's check (modules/images/media.ts), by the same header
    signedInBy: async (
      headers: Record<string, string | undefined>,
    ): Promise<{ token: string; session: SignInSession } | null> => {
      const userId = testUserOf(headers);
      return Promise.resolve(
        userId === null ? null : { token: 'stand-in', session: standInSession(userId) },
      );
    },
    requireUser: (ctx: {
      request: { headers: Record<string, string | undefined> };
      response: { setStatusCode: (code: 401) => void };
      state: Record<string, unknown>;
    }): { error: string } | undefined => {
      const userId = testUserOf(ctx.request.headers);
      if (userId === null) {
        ctx.response.setStatusCode(401);
        return { error: 'Not signed in' };
      }
      ctx.state['userId'] = userId;
      ctx.state['session'] = standInSession(userId);
      return undefined;
    },
  }));
};
