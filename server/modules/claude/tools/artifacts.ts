import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ARTIFACT_CONTENT_MAX_BYTES,
  ARTIFACT_FRAME_CALL_MAX,
  ARTIFACT_TITLE_MAX,
  FRAME_GAP,
  FRAME_LABEL_MAX,
  FRAME_WIDTH_DEFAULT,
  FRAME_WIDTH_MAX,
  FRAME_WIDTH_MIN,
  artifactKinds,
} from '../../../../shared/validation/Artifact';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import type { ArtifactWritten } from './artifactOps';

/*
 * artifact_create, artifact_update and artifact_read: the agent's side of artifacts. An artifact is
 * one canvas the owner opens in the hub, with one or more labelled frames (each an HTML or markdown
 * page) side by side; the owner marks the frames up (circles, arrows, freehand, pinned comments)
 * and discusses them (modules/artifacts/, sessions/hubArtifacts.ts). Every agent has all three
 * (shared/validation/Claude.ts alwaysOnHubTools), a consultant excepted as for share_image, and any
 * agent of the owner may read or change any artifact of the owner, whoever made it.
 */

const LINK_TEXT =
  'The link is a path, /artifacts/<id>, which the owner opens in the hub; give it to the owner or another agent, which reads it with artifact_read (the tools take the link or the bare id).';

const FRAME_TEXT = `A frame has a label (1 to ${FRAME_LABEL_MAX} characters, such as "A: top-bar button"), a kind and its content. kind "html" shows in a sandboxed frame (scripts run, but the page cannot reach the hub's cookies or API, and loads nothing from the hub), so put the whole page in one self-contained document with inline CSS and JavaScript; kind "markdown" is rendered as markdown. Each frame's content is at most 2 MB. A frame is drawn at its full page height, so give it a width, not a height`;

const LAYOUT_TEXT = `A frame's width is ${FRAME_WIDTH_MIN} to ${FRAME_WIDTH_MAX} canvas pixels (default ${FRAME_WIDTH_DEFAULT}); x and y are its top-left corner, any finite number, negative included. A new frame left without x, y or width is placed for you: right of the rightmost frame with ${FRAME_GAP} px between, level with it, ${FRAME_WIDTH_DEFAULT} wide (the first frame at 0, 0)`;

export const ARTIFACT_CREATE_DESCRIPTION = `Make an artifact: one canvas of 1 to ${ARTIFACT_FRAME_CALL_MAX} labelled frames the owner can open in the hub, pan and zoom like Figma, mark up with circles, arrows, freehand strokes and pinned comments, and discuss with you. Use several frames to show variants side by side (for example "A: top-bar button" and "B: sidebar button"); use one frame for a single mockup, page or document. ${FRAME_TEXT}. The frames are laid out left to right in the order given, level at y 0, ${FRAME_GAP} px apart, each at its width (default ${FRAME_WIDTH_DEFAULT}, ${FRAME_WIDTH_MIN} to ${FRAME_WIDTH_MAX}). The artifact is saved as version 1. projectId left out files it under your session's current project (none, if your session has none); null files it under no project; an id must be one of the owner's projects (list_projects). Artifacts are stored in the hub, never in a project folder, so nothing is written to your working directory. A refused frame (an empty label or content, a content over 2 MB, a bad width) refuses the whole call and nothing is made. Answers with the artifact's id, version 1, its link, and each frame's id and label (the frame ids are what artifact_update takes). ${LINK_TEXT} To change it later call artifact_update; to read the owner's marks call artifact_read. It cannot delete an artifact, and every agent of the owner can read and update it.`;

export const ARTIFACT_UPDATE_DESCRIPTION = `Change an existing artifact: add, edit, remove and move frames, and rename the artifact, in one all-or-nothing call (if any entry is refused nothing changes and the refusal names it). The changes apply in this order: remove, update, add, move. A call with at least one entry in add, update or remove makes exactly one new version, and the earlier versions stay, so the owner's marks stay pinned to the version and frame they were drawn on; a call with only title or move makes no new version. Any agent of the owner may update any artifact of the owner, including one another agent made. frame is always a frame's id (from artifact_create, artifact_update or artifact_read); a frame already removed, or one of another artifact, is refused. At most ${ARTIFACT_FRAME_CALL_MAX} entries in each of add, update, remove and move, and at least one thing to change in all. add makes new frames: ${FRAME_TEXT}. update changes a frame's label and/or content (send the whole content, not a patch; a frame's kind cannot change, remove it and add one instead; one update per frame per call). remove takes a frame off the artifact from the new version on (older versions keep it); removing the last frame is refused, so to replace everything add the new frames in the same call. move changes where a frame sits and its width: give at least one of x, y, width per entry. ${LAYOUT_TEXT}. title is a new artifact title, 1 to ${ARTIFACT_TITLE_MAX} characters; left out keeps it. The owner's open viewer reloads at once. Answers with the version and each frame's id and label. ${LINK_TEXT} It cannot change the project, delete a version or an artifact, or delete or answer marks. A link or id that is not one of the owner's artifacts is refused with "No such artifact".`;

export const ARTIFACT_READ_DESCRIPTION = `Read an artifact and the owner's marks on it: its title, project, creator, latest version number, every frame present at the version asked (the latest by default) with its id, label, kind, width and content, and the marks grouped by frame label, each with its shape and place in its frame's own pixels, the version it was drawn on, the element under it (selector and text snippet) and the owner's comment. Use it when the owner gives you an artifact link or id (an old board link, /artifacts/boards/<id>, also works), or says they marked something up. Any agent of the owner can read any artifact of the owner, an archived one included. It changes nothing: it does not mark anything as sent, and marks the owner attached to a chat message reach you with that message anyway, in the same format. unsentMarksOnly true shows only the marks not yet sent to any agent; left out or false, every mark of every version. A version the artifact does not have is refused, naming the versions it has. The content can be large (up to 2 MB per frame). ${LINK_TEXT}`;

const artifactField = z
  .string()
  .min(1)
  .max(2000)
  .describe(
    'The artifact: its id (a uuid) or its link, a path or URL ending /artifacts/<id>, as artifact_create answered or as the owner pasted it',
  );

const frameIdField = z
  .string()
  .min(1)
  .max(100)
  .describe("A frame's id (a uuid), as artifact_create, artifact_update or artifact_read answered");

const labelField = z
  .string()
  .min(1)
  .max(FRAME_LABEL_MAX)
  .describe(`The frame's label, 1 to ${FRAME_LABEL_MAX} characters, shown above it on the canvas`);

const contentField = z
  .string()
  .min(1)
  .max(ARTIFACT_CONTENT_MAX_BYTES)
  .describe(
    'The whole content of the frame, at most 2 MB: for html a complete self-contained document (inline CSS and JavaScript, no external requests), for markdown the markdown text',
  );

const kindField = z
  .enum(artifactKinds)
  .describe('"html" (rendered in a sandboxed frame) or "markdown" (rendered as markdown)');

const titleField = z.string().min(1).max(ARTIFACT_TITLE_MAX);

const coordinateField = z.number().finite();
const widthField = z.number().finite().min(FRAME_WIDTH_MIN).max(FRAME_WIDTH_MAX);

const createSchema = {
  title: titleField.describe(
    `What the owner sees in the Artifacts list, 1 to ${ARTIFACT_TITLE_MAX} characters`,
  ),
  projectId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      "A project id (list_projects) to file it under. Left out: your session's current project (none if it has none). null: no project",
    ),
  frames: z
    .array(
      z.object({
        label: labelField,
        kind: kindField,
        content: contentField,
        width: widthField
          .optional()
          .describe(
            `Width in canvas pixels, ${FRAME_WIDTH_MIN} to ${FRAME_WIDTH_MAX}; left out is ${FRAME_WIDTH_DEFAULT}`,
          ),
      }),
    )
    .min(1)
    .max(ARTIFACT_FRAME_CALL_MAX)
    .describe(`The frames, 1 to ${ARTIFACT_FRAME_CALL_MAX}, placed left to right in this order`),
};

const updateSchema = {
  artifact: artifactField,
  title: titleField
    .optional()
    .describe('A new title; left out keeps the current one. Cannot be empty'),
  add: z
    .array(
      z.object({
        label: labelField,
        kind: kindField,
        content: contentField,
        width: widthField
          .optional()
          .describe(
            `Width in canvas pixels, ${FRAME_WIDTH_MIN} to ${FRAME_WIDTH_MAX}; left out is ${FRAME_WIDTH_DEFAULT}`,
          ),
        x: coordinateField
          .optional()
          .describe('Left edge in canvas pixels; left out is placed right of the rightmost frame'),
        y: coordinateField
          .optional()
          .describe('Top edge in canvas pixels; left out is level with the rightmost frame'),
      }),
    )
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(`Frames to add, at most ${ARTIFACT_FRAME_CALL_MAX}. Left out or empty: none added`),
  update: z
    .array(
      z.object({
        frame: frameIdField,
        label: labelField.optional().describe('A new label; left out keeps it'),
        content: contentField
          .optional()
          .describe("The new whole content, replacing the frame's; left out keeps it"),
      }),
    )
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Frames to change, at most ${ARTIFACT_FRAME_CALL_MAX}, each present now, once per call, with a label and/or content. Left out or empty: none changed`,
    ),
  remove: z
    .array(frameIdField)
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Ids of frames to remove, at most ${ARTIFACT_FRAME_CALL_MAX}, each present now; the last frame cannot be removed. Left out or empty: none removed`,
    ),
  move: z
    .array(
      z.object({
        frame: frameIdField,
        x: coordinateField.optional().describe('New left edge in canvas pixels; left out keeps it'),
        y: coordinateField.optional().describe('New top edge in canvas pixels; left out keeps it'),
        width: widthField
          .optional()
          .describe(
            `New width in canvas pixels, ${FRAME_WIDTH_MIN} to ${FRAME_WIDTH_MAX}; left out keeps it`,
          ),
      }),
    )
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Frames to move or resize, at most ${ARTIFACT_FRAME_CALL_MAX}, each present now and with at least one of x, y, width. Moving makes no new version. Left out or empty: none moved`,
    ),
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

const frameLines = (frames: ArtifactWritten['frames']): string =>
  frames.length === 0
    ? 'No frames.'
    : frames.map((frame) => `- Frame ${frame.id}: ${JSON.stringify(frame.label)}`).join('\n');

export const artifactCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof createSchema>> =>
  tool('artifact_create', ARTIFACT_CREATE_DESCRIPTION, createSchema, async (input) => {
    try {
      const made = await ops.artifactCreate(input);
      return toolText(
        `Created artifact ${made.id}, version ${made.version}. Link: ${made.link}\nFrames:\n${frameLines(made.frames)}\nThe owner can open it in the hub and mark it up; read the marks with artifact_read.`,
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
        `Artifact ${saved.id} is at version ${saved.version}. Link: ${saved.link}\nFrames:\n${frameLines(saved.frames)}`,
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
      const frames =
        read.frames.length === 0
          ? ['No frames at this version.']
          : read.frames.flatMap((frame) => [
              `--- frame ${frame.id}: ${JSON.stringify(frame.label)} (${frame.kind}, width ${frame.width}), version ${read.version} ---`,
              frame.content,
            ]);
      return toolText(
        [
          `Artifact ${read.id}: ${JSON.stringify(read.title)}`,
          `Link: ${read.link}`,
          `Project: ${read.projectName ?? 'none'}. Made by: ${read.creatorName ?? 'an agent that no longer exists'}.`,
          `Latest version: ${read.latestVersion}. Frames below are as of version ${read.version}.`,
          '',
          marks,
          '',
          ...frames,
        ].join('\n'),
      );
    } catch (error) {
      return failure('Artifact not read', error);
    }
  });
