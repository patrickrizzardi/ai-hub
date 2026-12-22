import type { SessionQuestionView } from '@shared/validation/SessionQuestion';
import type { PressBody, WalkthroughView } from '@shared/validation/Walkthrough';

import { questionRoute } from './testRoutes';

export const walkthroughRoute = (
  held: Record<string, Array<WalkthroughView>>,
  path: string,
  method: string,
  body: unknown,
): Response | undefined => {
  const json = (answer: unknown, status = 200): Response =>
    new Response(JSON.stringify(answer), { status });
  const list = /^\/sessions\/([^/]+)\/walkthroughs$/.exec(path);
  if (method === 'GET' && list?.[1] !== undefined) {
    return json({ walkthroughs: held[list[1]] ?? [] });
  }
  const press = /^\/walkthroughs\/([^/]+)\/press$/.exec(path);
  if (method !== 'POST' || press?.[1] === undefined) {
    return undefined;
  }
  const given = JSON.parse(typeof body === 'string' ? body : '{}') as PressBody;
  for (const views of Object.values(held)) {
    const at = views.findIndex((view) => view.id === press[1]);
    const view = views[at];
    if (view === undefined) {
      continue;
    }
    const pressed = view.steps.findIndex((step) => step.key === given.stepKey);
    const steps = view.steps.map((step, position) => {
      if (position === pressed) {
        return { ...step, state: given.kind === 'skip' ? 'skipped' : 'done' } as const;
      }
      return position === pressed + 1 ? ({ ...step, state: 'current' } as const) : step;
    });
    const pressView = {
      id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
      stepKey: given.stepKey,
      kind: given.kind,
      answer: given.answer ?? null,
      state: 'queued',
      failure: null,
      createdAt: '2026-10-30T12:05:00.000Z',
      deliveredAt: null,
    } as const;
    const next = { ...view, steps, presses: [...view.presses, pressView] };
    views[at] = next;
    return json(next);
  }
  return json({ error: 'No such walkthrough' }, 404);
};

export const recordedRoute = ({
  held,
  exchange,
  requests,
}: {
  readonly held: {
    readonly questions: Record<string, Array<SessionQuestionView>>;
    readonly walkthroughs: Record<string, Array<WalkthroughView>>;
  };
  readonly exchange: { readonly method: string; readonly path: string; readonly body: unknown };
  readonly requests: Array<{ method: string; path: string; body?: unknown }>;
}): Response | undefined => {
  const { method, path, body } = exchange;
  const answer =
    questionRoute(held.questions, path, method, body) ??
    walkthroughRoute(held.walkthroughs, path, method, body);
  if (answer !== undefined) {
    requests.push({
      method,
      path,
      ...(method === 'POST' ? { body: JSON.parse(body as string) as unknown } : {}),
    });
  }
  return answer;
};
