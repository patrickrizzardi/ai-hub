import type { BoardPlanView, TaskView } from '@shared/validation/Board';
import { BoardConflictSchema } from '@shared/validation/Board';
import * as v from 'valibot';

import type { Request, Transport } from '../../library/api/http';
import { ApiError, apiBase, useTransport } from '../../library/api/http';

/** A 409 from the board: the message to show, and the fresh row the hub holds for the card or plan. */
export class BoardConflict extends ApiError {
  readonly current: TaskView | BoardPlanView;

  constructor(message: string, current: TaskView | BoardPlanView) {
    super(409, message);
    this.current = current;
  }
}

const readFailure = async (response: Response): Promise<ApiError> => {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const conflict = v.safeParse(BoardConflictSchema, body);
  if (response.status === 409 && conflict.success) {
    return new BoardConflict(conflict.output.error, conflict.output.current);
  }
  const { error, issues } = (body ?? {}) as {
    error?: unknown;
    issues?: Array<{ path: string; message: string }>;
  };
  return new ApiError(
    response.status,
    typeof error === 'string' ? error : `The server answered ${response.status}`,
    issues ?? [],
  );
};

/**
 * A JSON request against the board's routes. It reads like every other request, except that a 409
 * carrying `{ error, current }` throws a BoardConflict, so the caller can swap the fresh row in
 * and say why the write was refused.
 */
export const makeBoardRequest =
  (transport: Transport): Request =>
  async <Body>(method: string, path: string, body?: unknown): Promise<Body> => {
    const response = await transport.fetch(`${apiBase}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw await readFailure(response);
    }
    return (await response.json()) as Body;
  };

export const useBoardRequest = (): Request => makeBoardRequest(useTransport());
