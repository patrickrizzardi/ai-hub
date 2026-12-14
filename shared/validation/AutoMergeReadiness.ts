import * as v from 'valibot';

export const readinessStates = ['ready', 'notReady', 'cantJudge', 'noGithub'] as const;

export const kindGroups = ['core', 'webUi'] as const;

const KindBaseFields = {
  id: v.string(),
  group: v.picklist(kindGroups),
  catches: v.string(),
};

export const KindReadinessSchema = v.variant('state', [
  v.object({
    ...KindBaseFields,
    state: v.literal('covered'),
    check: v.string(),
    defines: v.array(v.string()),
  }),
  v.object({ ...KindBaseFields, state: v.literal('na'), reason: v.string() }),
  v.object({ ...KindBaseFields, state: v.literal('waived'), reason: v.string() }),
  v.object({ ...KindBaseFields, state: v.literal('missing'), problem: v.string() }),
]);

export type KindReadiness = v.InferOutput<typeof KindReadinessSchema>;

export const manifestStates = ['found', 'missing', 'invalid', 'unreadable'] as const;

export const featureMapStates = ['ok', 'missing', 'unreadable'] as const;

export const AutoMergeReadinessSchema = v.object({
  projectId: v.number(),
  state: v.picklist(readinessStates),
  problems: v.array(v.string()),
  baseRef: v.nullable(v.string()),
  baseSha: v.nullable(v.string()),
  readAt: v.string(),
  manifest: v.object({
    state: v.picklist(manifestStates),
    problem: v.nullable(v.string()),
    namedKinds: v.number(),
  }),
  featureMap: v.object({
    needed: v.boolean(),
    state: v.picklist(featureMapStates),
  }),
  missing: v.array(v.string()),
  kinds: v.array(KindReadinessSchema),
});

export type AutoMergeReadiness = v.InferOutput<typeof AutoMergeReadinessSchema>;
