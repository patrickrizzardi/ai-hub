import * as v from 'valibot';
import { listedPullOf } from '../pullList/githubPulls';
import type { ListedPull } from '../pullList/githubPulls';

export const PullPayloadSchema = v.object({
  number: v.number(),
  state: v.optional(v.string()),
  draft: v.optional(v.boolean()),
  title: v.optional(v.string()),
  body: v.optional(v.nullable(v.string())),
  html_url: v.optional(v.string()),
  updated_at: v.optional(v.string()),
  merged_at: v.optional(v.nullable(v.string())),
  closed_at: v.optional(v.nullable(v.string())),
  labels: v.optional(v.array(v.object({ name: v.optional(v.string()) }))),
  head: v.optional(
    v.object({
      sha: v.optional(v.string()),
      ref: v.optional(v.string()),
      repo: v.optional(v.nullable(v.object({ full_name: v.optional(v.string()) }))),
    }),
  ),
  base: v.optional(v.object({ ref: v.optional(v.string()) })),
});

export const listedPullOfPayload = (payload: v.InferOutput<typeof PullPayloadSchema>): ListedPull =>
  listedPullOf(payload);
