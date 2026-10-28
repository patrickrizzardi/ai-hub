import * as v from 'valibot';

export const ProjectTagSchema = v.object({
  projectId: v.number(),
  tagId: v.number(),
  // The owner of both the project and the tag; the database rejects a link across users.
  userId: v.number(),
});

export type ProjectTagAttributes = v.InferOutput<typeof ProjectTagSchema>;
