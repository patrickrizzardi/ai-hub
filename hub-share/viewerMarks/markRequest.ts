import type { ChangeKind, EditBody, Failure } from './editLogic';
import { failureOf } from './editLogic';
import { reportFailure } from './dom';
import { guestHeaders } from './guestRequest';
import type { LayerContext } from './types';

export type ChangeResult = { ok: true } | { ok: false; failure: Failure; reason: string | null };

const reasonOf = async (response: Response): Promise<string | null> => {
  try {
    const answered: unknown = await response.json();
    if (typeof answered === 'object' && answered !== null && 'error' in answered) {
      return `${String(answered.error)}.`;
    }
  } catch {
    return null;
  }
  return null;
};

const METHODS: Record<ChangeKind, string> = { edit: 'PATCH', delete: 'DELETE', undelete: 'POST' };

export const requestChange = async (
  context: LayerContext,
  id: string,
  kind: ChangeKind,
  body: EditBody | null,
): Promise<ChangeResult> => {
  try {
    const response = await fetch(
      `${context.marksAddress}/${id}${kind === 'undelete' ? '/undelete' : ''}`,
      {
        method: METHODS[kind],
        credentials: 'same-origin',
        redirect: 'manual',
        headers: {
          ...(body === null ? {} : { 'Content-Type': 'application/json' }),
          ...guestHeaders(context),
        },
        body: body === null ? null : JSON.stringify(body),
      },
    );
    if (response.status === 200) {
      return { ok: true };
    }
    const failure = failureOf(response.status, response.type);
    return { ok: false, failure, reason: failure === 'failed' ? await reasonOf(response) : null };
  } catch (error) {
    reportFailure(error);
    return { ok: false, failure: 'failed', reason: null };
  }
};
