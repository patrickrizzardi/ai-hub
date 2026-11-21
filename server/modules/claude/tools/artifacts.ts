import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ARTIFACT_CONTENT_MAX_BYTES,
  ARTIFACT_TITLE_MAX,
  artifactKinds,
} from '../../../../shared/validation/Artifact';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * artifact_create, artifact_update and artifact_read: the agent's side of artifacts, an HTML or
 * markdown mockup kept in the hub that the owner views, marks up (circles, arrows, freehand, pinned
 * comments) and discusses (modules/artifacts/, sessions/hubArtifacts.ts). Every agent has all
 * three (shared/validation/Claude.ts alwaysOnHubTools), a consultant excepted as for share_image,
 * and any agent of the owner may read or update any artifact of the owner, whoever made it.
 */

const LINK_TEXT =
  'The link is a path, /artifacts/<id>, which the owner opens in the hub; give it to the owner or another agent, which reads it with artifact_read (the tools take the link or the bare id).';

export const ARTIFACT_CREATE_DESCRIPTION = `Make an artifact: a mockup, page or document the owner can open in the hub, mark up with circles, arrows, freehand strokes and pinned comments, and discuss with you. kind "html" shows in a sandboxed frame (scripts run, but the page cannot reach the hub's cookies or API, and loads nothing from the hub), so put the whole page in one self-contained document with inline CSS and JavaScript; kind "markdown" is rendered as markdown. The content is saved as version 1, at most 2 MB. projectId left out files it under your session's current project (none, if your session has none); null files it under no project; an id must be one of the owner's projects (list_projects). Artifacts are stored in the hub, never in a project folder, so nothing is written to your working directory. Answers with the artifact's id, its version (1) and its link. ${LINK_TEXT} To change it later call artifact_update; to read the owner's marks call artifact_read. It cannot delete an artifact, and every agent of the owner can read and update it.`;

export const ARTIFACT_UPDATE_DESCRIPTION = `Save a new version of an existing artifact: the content you give becomes the next version number and the earlier versions stay, so the owner's marks stay pinned to the version they were drawn on. Any agent of the owner may update any artifact of the owner, including one another agent made. The content replaces the whole page or document (send all of it, not a patch), at most 2 MB. The owner's open viewer reloads at once. Answers with the new version number and the link. ${LINK_TEXT} The title stays as it is unless you give a new one. It cannot change the kind (html or markdown), move the artifact to another project, delete a version or an artifact, or delete or answer marks. A link or id that is not one of the owner's artifacts is refused with "No such artifact".`;

export const ARTIFACT_READ_DESCRIPTION = `Read an artifact and the owner's marks on it: its title, kind, project, creator, latest version number, the content of the version asked (the latest by default) and the marks, each with its shape and place in the document's pixels, the version it was drawn on, the element under it (selector and text snippet) and the owner's comment. Use it when the owner gives you an artifact link or id, or says they marked something up. Any agent of the owner can read any artifact of the owner. It changes nothing: it does not mark anything as sent, and marks the owner attached to a chat message reach you with that message anyway, in the same format. unsentMarksOnly true shows only the marks not yet sent to any agent; left out or false, every mark of every version. A version the artifact does not have is refused, naming the versions it has. The content can be large (up to 2 MB). ${LINK_TEXT}`;

const artifactField = z
  .string()
  .min(1)
  .max(2000)
  .describe(
    'The artifact: its id (a uuid) or its link, a path or URL ending /artifacts/<id>, as artifact_create answered or as the owner pasted it',
  );

const contentField = z
  .string()
  .min(1)
  .max(ARTIFACT_CONTENT_MAX_BYTES)
  .describe(
    'The whole content, at most 2 MB: for html a complete self-contained document (inline CSS and JavaScript, no external requests), for markdown the markdown text',
  );

const titleField = z.string().min(1).max(ARTIFACT_TITLE_MAX);

const createSchema = {
  title: titleField.describe(
    `What the owner sees in the Artifacts list, 1 to ${ARTIFACT_TITLE_MAX} characters`,
  ),
  kind: z
    .enum(artifactKinds)
    .describe('"html" (rendered in a sandboxed frame) or "markdown" (rendered as markdown)'),
  content: contentField,
  projectId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      "A project id (list_projects) to file it under. Left out: your session's current project (none if it has none). null: no project",
    ),
};

const updateSchema = {
  artifact: artifactField,
  content: contentField,
  title: titleField
    .optional()
    .describe('A new title; left out keeps the current one. Cannot be empty'),
};

const readSchema = {
  artifact: artifactField,
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The version to read, 1 or more; left out reads the latest'),
  unsentMarksOnly: z
    .boolean()
    .optional()
    .describe(
      'true: only the marks not yet sent to an agent. false or left out: every mark of every version',
    ),
};

export const artifactCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof createSchema>> =>
  tool('artifact_create', ARTIFACT_CREATE_DESCRIPTION, createSchema, async (input) => {
    try {
      const made = await ops.artifactCreate(input);
      return toolText(
        `Created artifact ${made.id}, version ${made.version}. Link: ${made.link}\nThe owner can open it in the hub and mark it up; read the marks with artifact_read.`,
      );
    } catch (error) {
      return failure('Artifact not created', error);
    }
  });

export const artifactUpdateTool = (ops: HubOps): ReturnType<typeof tool<typeof updateSchema>> =>
  tool('artifact_update', ARTIFACT_UPDATE_DESCRIPTION, updateSchema, async (input) => {
    try {
      const saved = await ops.artifactUpdate(input);
      return toolText(
        `Saved artifact ${saved.id} as version ${saved.version}. Link: ${saved.link}`,
      );
    } catch (error) {
      return failure('Artifact not updated', error);
    }
  });

export const artifactReadTool = (ops: HubOps): ReturnType<typeof tool<typeof readSchema>> =>
  tool('artifact_read', ARTIFACT_READ_DESCRIPTION, readSchema, async (input) => {
    try {
      const read = await ops.artifactRead(input);
      const none = input.unsentMarksOnly === true ? 'No unsent marks.' : 'No marks.';
      const marks =
        read.marksText === ''
          ? none
          : `${read.markCount} mark${read.markCount === 1 ? '' : 's'}:\n${read.marksText}`;
      return toolText(
        [
          `Artifact ${read.id}: ${JSON.stringify(read.title)} (${read.kind})`,
          `Link: ${read.link}`,
          `Project: ${read.projectName ?? 'none'}. Made by: ${read.creatorName ?? 'an agent that no longer exists'}.`,
          `Latest version: ${read.latestVersion}. Content below is version ${read.version}.`,
          '',
          marks,
          '',
          `--- content of version ${read.version} ---`,
          read.content,
        ].join('\n'),
      );
    } catch (error) {
      return failure('Artifact not read', error);
    }
  });
