import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ARTIFACT_CONTENT_MAX_BYTES,
  ARTIFACT_FRAME_CALL_MAX,
  ARTIFACT_TITLE_MAX,
  FRAME_LABEL_MAX,
  REPO_REF_MAX,
  artifactKinds,
} from '../../../../shared/validation/Artifact';
import { TEXT_EDIT_CALL_MAX } from '../../../../shared/validation/TextEdit';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import type { ArtifactWritten } from './artifactOps';
import { escapePromptText } from '../../notes/promptText';

/*
 * artifact_create, artifact_update and artifact_read: the agent's side of artifacts. An artifact is
 * one item the owner opens in the hub, with one or more labelled frames (each an HTML or markdown
 * page), shown as tabs or side by side; the owner marks the frames up (circles, arrows, freehand, pinned comments)
 * and discusses them (modules/artifacts/, sessions/hubArtifacts.ts). Every agent has all three
 * (shared/validation/Claude.ts alwaysOnHubTools), a consultant excepted as for share_image, and any
 * agent of the owner may read or change any artifact of the owner, whoever made it.
 */

const LINK_TEXT =
  'The link is a path, /artifacts/<id>, which the owner opens in the hub; give it to the owner or another agent, which reads it with artifact_read (the tools take the link or the bare id).';

const FAILURE_TEXT =
  'When the hub itself fails (a database error), the refusal says so and gives the error code with the failing part of its message, never a generic text.';

const FRAME_TEXT = `A frame has a label (1 to ${FRAME_LABEL_MAX} characters, such as "A: top-bar button"), a kind and its content. kind "html" shows in a sandboxed frame (scripts run, but the page cannot reach the hub's cookies or API, and loads nothing from the hub), so put the whole page in one self-contained document with inline CSS and JavaScript; kind "markdown" is rendered as markdown; kind "repo" shows a file of one of the owner's projects' repositories, read live when the frame is opened, so give it repo (projectId, path from the repository root, optional ref) and no content. A repo frame's ref is a branch, tag or commit sha; left out it follows the project's default branch, so a new commit on it shows with no update to the artifact. The hub reads only the refs its repository already has (a GitHub project's branches are as of the hub's last fetch), and the file must be UTF-8 text of at most 2 MB, a regular file, not a folder or symlink; a path or ref that names nothing is refused here and, once the file moves or goes later, the owner sees a note naming path and ref in place of the file. Each html or markdown frame's content is at most 2 MB. The owner's viewer shows each frame in a fixed-height area where the page scrolls inside, so a page can be any height`;

export const ARTIFACT_CREATE_DESCRIPTION = `Make an artifact: one artifact of 1 to ${ARTIFACT_FRAME_CALL_MAX} labelled frames the owner can open in the hub as tabs or side by side, mark up with circles, arrows, freehand strokes and pinned comments, and discuss with you. Use several frames to show variants (for example "A: top-bar button" and "B: sidebar button"; a label prefix shared by every frame up to " — " is shown once); use one frame for a single mockup, page or document. ${FRAME_TEXT}. The frames are the tabs, in the order given. The artifact is saved as version 1. projectId left out files it under your session's current project (none, if your session has none); null files it under no project; an id must be one of the owner's projects (list_projects). Artifacts are stored in the hub, never in a project folder, so nothing is written to your working directory. A refused frame (an empty label or content, a content over 2 MB) refuses the whole call and nothing is made. Answers with the artifact's id, version 1, its link, and each frame's id and label (the frame ids are what artifact_update takes). ${LINK_TEXT} To change it later call artifact_update; to read the owner's marks call artifact_read. It cannot delete an artifact, and every agent of the owner can read and update it. ${FAILURE_TEXT}`;

export const ARTIFACT_UPDATE_DESCRIPTION = `Change an existing artifact: add, edit and remove frames, and rename the artifact, in one all-or-nothing call (if any entry is refused nothing changes and the refusal names it). The changes apply in this order: remove, update, add. A call with at least one entry in add, update or remove makes exactly one new version, and the earlier versions stay, so the owner's marks stay pinned to the version and frame they were drawn on; a call with only a title makes no new version. Any agent of the owner may update any artifact of the owner, including one another agent made. frame is always a frame's id (from artifact_create, artifact_update or artifact_read); a frame already removed, or one of another artifact, is refused. At most ${ARTIFACT_FRAME_CALL_MAX} entries in each of add, update and remove, and at least one thing to change in all. add makes new frames: ${FRAME_TEXT}. update changes a frame's label, its content or parts of its content (a frame's kind cannot change, remove it and add one instead; one update per frame per call). For a repo frame, repo repoints it: projectId, path and ref each left out keep their value and ref null goes back to the default branch; content and edits are refused on it. To change part of a frame send "edits", which is much cheaper than resending the page: each edit is an exact-text replacement, "oldText" (matched literally, character for character, never as a pattern) replaced by "newText". Prefer "edits" for a small change and "content" for a rewrite. Edits apply in order, each to the result of the one before, starting from the frame's content at the artifact's latest version. Unless replaceAll is true, "oldText" must occur exactly once (add surrounding text to make it unique); with replaceAll true it replaces every occurrence and must occur at least once. An entry has "edits" or "content", never both; label goes with either. An edit that matches nowhere, or more than once without replaceAll, refuses the whole call, naming the frame id, the edit's position (from 0) and how many times "oldText" matched; so does a result that is empty or over 2 MB. remove takes a frame off the artifact from the new version on (older versions keep it); removing the last frame is refused, and so is updating or removing a video or screenshot frame, which the hub records and no tool can change, so to replace everything add the new frames in the same call. A new frame goes after the existing ones. title is a new artifact title, 1 to ${ARTIFACT_TITLE_MAX} characters; left out keeps it. The owner's open viewer reloads at once. Answers with the version and each frame's id and label. ${LINK_TEXT} It cannot change the project, delete a version or an artifact, or delete or answer marks. A link or id that is not one of the owner's artifacts is refused with "No such artifact". ${FAILURE_TEXT}`;

export const ARTIFACT_READ_DESCRIPTION = `Read an artifact and the owner's marks on it: its title, project, creator, latest version number, every frame present at the version asked (the latest by default) with its id, label, kind, width (the page width the side-by-side view draws it at) and content (a video or screenshot frame, which the hub records, shows a one-line note instead; a repo frame shows its file as read now, headed by its project, path, ref and commit, or the reason the file cannot be shown), and the marks grouped by frame label, each with its shape and place in its frame's own pixels, the version it was drawn on, the element under it (selector and text snippet) and the owner's comment. Use it when the owner gives you an artifact link or id (an old board link, /artifacts/boards/<id>, also works), or says they marked something up. Any agent of the owner can read any artifact of the owner, an archived one included. It changes nothing: it does not mark anything as sent, and marks the owner attached to a chat message reach you with that message anyway, in the same format. unsentMarksOnly true shows only the marks not yet sent to any agent; left out or false, every mark of every version. A version the artifact does not have is refused, naming the versions it has. The content can be large (up to 2 MB per frame). ${LINK_TEXT} ${FAILURE_TEXT}`;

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
  .describe(`The frame's label, 1 to ${FRAME_LABEL_MAX} characters, shown on its tab`);

const contentField = z
  .string()
  .min(1)
  .max(ARTIFACT_CONTENT_MAX_BYTES)
  .describe(
    'The whole content of the frame, at most 2 MB: for html a complete self-contained document (inline CSS and JavaScript, no external requests), for markdown the markdown text. A repo frame takes none',
  );

const editField = z.object({
  oldText: z
    .string()
    .min(1)
    .max(ARTIFACT_CONTENT_MAX_BYTES)
    .describe(
      'The text to replace, matched exactly (no pattern, no whitespace changes). Must occur exactly once in the frame unless replaceAll is true',
    ),
  newText: z
    .string()
    .max(ARTIFACT_CONTENT_MAX_BYTES)
    .describe('The text to put in its place; an empty string deletes the match'),
  replaceAll: z
    .boolean()
    .optional()
    .describe(
      'true: replace every occurrence of oldText (it must occur at least once). false or left out: oldText must occur exactly once',
    ),
});

const kindField = z
  .enum(artifactKinds)
  .describe(
    '"html" (rendered in a sandboxed frame), "markdown" (rendered as markdown) or "repo" (a file of a project repository, shown live)',
  );

const repoLinkFields = {
  projectId: z.number().int().positive().describe("One of the owner's projects (list_projects)"),
  path: z
    .string()
    .min(1)
    .max(1000)
    .describe('The file, relative to the repository root, such as docs/feature-map.html'),
  ref: z
    .string()
    .min(1)
    .max(REPO_REF_MAX)
    .nullable()
    .describe(
      "A branch, tag or commit sha of the project's repository in the hub. Left out or null: the project's default branch",
    ),
};

const repoField = z
  .object({ ...repoLinkFields, ref: repoLinkFields.ref.optional() })
  .describe('Only for kind "repo", which takes no content');

const repoPatchField = z
  .object({
    projectId: repoLinkFields.projectId.optional(),
    path: repoLinkFields.path.optional(),
    ref: repoLinkFields.ref.optional(),
  })
  .describe(
    'Repoints a repo frame: each left out keeps its value, ref null follows the default branch. Not allowed with content or edits',
  );

const titleField = z.string().min(1).max(ARTIFACT_TITLE_MAX);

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
        content: contentField.optional(),
        repo: repoField.optional(),
      }),
    )
    .min(1)
    .max(ARTIFACT_FRAME_CALL_MAX)
    .describe(`The frames, 1 to ${ARTIFACT_FRAME_CALL_MAX}, the tabs in this order`),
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
        content: contentField.optional(),
        repo: repoField.optional(),
      }),
    )
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Frames to add after the existing ones, at most ${ARTIFACT_FRAME_CALL_MAX}. Left out or empty: none added`,
    ),
  update: z
    .array(
      z.object({
        frame: frameIdField,
        label: labelField.optional().describe('A new label; left out keeps it'),
        content: contentField
          .optional()
          .describe(
            "The new whole content, replacing the frame's; left out keeps it. Use it to rewrite the frame; for a small change use edits. Not allowed together with edits",
          ),
        repo: repoPatchField.optional(),
        edits: z
          .array(editField)
          .min(1)
          .max(TEXT_EDIT_CALL_MAX)
          .optional()
          .describe(
            `Exact-text replacements of part of the frame's content, 1 to ${TEXT_EDIT_CALL_MAX}, applied in order, each to the result of the one before, starting from the frame's content at the artifact's latest version. Left out: no edits. Not allowed together with content`,
          ),
      }),
    )
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Frames to change, at most ${ARTIFACT_FRAME_CALL_MAX}, each present now, once per call, with a label, content or edits. Left out or empty: none changed`,
    ),
  remove: z
    .array(frameIdField)
    .max(ARTIFACT_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Ids of frames to remove, at most ${ARTIFACT_FRAME_CALL_MAX}, each present now; the last frame cannot be removed. Left out or empty: none removed`,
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
              `--- frame ${frame.id}: ${JSON.stringify(escapePromptText(frame.label))} (${frame.kind}, width ${frame.width}), version ${read.version} ---`,
              frame.content,
            ]);
      return toolText(
        [
          `Artifact ${read.id}: ${JSON.stringify(escapePromptText(read.title))}`,
          `Link: ${read.link}`,
          `Project: ${read.projectName === null ? 'none' : escapePromptText(read.projectName)}. Made by: ${read.creatorName === null ? 'an agent that no longer exists' : escapePromptText(read.creatorName)}.`,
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
