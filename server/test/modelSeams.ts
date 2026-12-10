import { mock } from 'bun:test';
import type { RulePicker } from '../modules/relevance/picker';
import type { OwnerReplyModel } from '../modules/sessions/ownerReplyModel';
import type { SessionTitleModel } from '../modules/sessions/sessionTitleModel';

const answersDone: OwnerReplyModel = {
  model: 'fake-ownerReplyModel',
  timeoutMs: 1000,
  classify: async () =>
    Promise.resolve({
      verdict: 'done',
      decision: null,
      model: 'fake-ownerReplyModel',
      usage: null,
    }),
};

const replaceExport = async (path: string, name: string, replacement: unknown): Promise<void> => {
  if (replacement === undefined) return;
  const real = (await import(path)) as Record<string, unknown>;
  await mock.module(path, () => ({ ...real, [name]: replacement }));
};

export const replaceModelSeams = async (options: {
  picker?: RulePicker;
  titleModel?: SessionTitleModel;
  ownerReplyModel?: OwnerReplyModel;
}): Promise<void> => {
  await replaceExport('../modules/relevance/haikuPicker', 'haikuPicker', options.picker);
  await replaceExport(
    '../modules/sessions/sessionTitleModel',
    'haikuTitleModel',
    options.titleModel,
  );
  await replaceExport(
    '../modules/sessions/ownerReplyModel',
    'haikuOwnerReplyModel',
    options.ownerReplyModel ?? answersDone,
  );
};
