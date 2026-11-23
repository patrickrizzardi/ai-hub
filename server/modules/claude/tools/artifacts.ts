import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  BOARD_FRAME_CALL_MAX,
  BOARD_FRAME_DEFAULT_HEIGHT,
  BOARD_FRAME_DEFAULT_WIDTH,
  BOARD_FRAME_GAP,
  BOARD_FRAME_MAX,
  BOARD_FRAME_MIN,
} from '../../../../shared/validation/ArtifactBoard';
import {
  ARTIFACT_CONTENT_MAX_BYTES,
  ARTIFACT_TITLE_MAX,
  artifactKinds,
} from '../../../../shared/validation/Artifact';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import type { BoardAnswer } from './artifactOps';

/*
 * artifact_create, artifact_update and artifact_read: the agent's side of artifacts, an HTML or
 * markdown mockup kept in the hub that the owner views, marks up (circles, arrows, freehand, pinned
 * comments) and discusses (modules/artifacts/, sessions/hubArtifacts.ts); and artifact_board_create,
 * artifact_board_frames and artifact_board_read, the same for a board that places several artifacts
 * as frames on one canvas. Every agent has all six (shared/validation/Claude.ts alwaysOnHubTools),
 * a consultant excepted as for share_image, and any agent of the owner may read or change any
 * artifact or board of the owner, whoever made it.
 */

const PLACEMENT_TEXT = `x and y are the frame's top-left corner in canvas pixels, any finite number, negative included; width and height are each ${BOARD_FRAME_MIN} to ${BOARD_FRAME_MAX}; each one left out is placed for you: right of the rightmost frame with ${BOARD_FRAME_GAP} px between, level with it, ${BOARD_FRAME_DEFAULT_WIDTH}×${BOARD_FRAME_DEFAULT_HEIGHT} (the first frame at 0, 0)`;

const BOARD_LINK_TEXT =
  'The link is a path, /artifacts/boards/<id>, which the owner opens in the hub; give it to the owner or another agent, which reads it with artifact_board_read (the tools take the link or the bare id).';

const LINK_TEXT =
  'The link is a path, /artifacts/<id>, which the owner opens in the hub; give it to the owner or another agent, which reads it with artifact_read (the tools take the link or the bare id).';

export const ARTIFACT_CREATE_DESCRIPTION = `Make an artifact: a mockup, page or document the owner can open in the hub, mark up with circles, arrows, freehand strokes and pinned comments, and discuss with you. kind "html" shows in a sandboxed frame (scripts run, but the page cannot reach the hub's cookies or API, and loads nothing from the hub), so put the whole page in one self-contained document with inline CSS and JavaScript; kind "markdown" is rendered as markdown. The content is saved as version 1, at most 2 MB. projectId left out files it under your session's current project (none, if your session has none); null files it under no project; an id must be one of the owner's projects (list_projects). Artifacts are stored in the hub, never in a project folder, so nothing is written to your working directory. board (a board's id or link, from artifact_board_create) places the new artifact on that board as a frame in the same call, so the artifact is made and placed together or not at all; x, y, width and height then place it (${PLACEMENT_TEXT}) and are refused without board. A board that is not one of the owner's is refused with "No such board" and no artifact is made. Answers with the artifact's id, its version (1), its link and, when placed, where. ${LINK_TEXT} To change it later call artifact_update; to read the owner's marks call artifact_read. It cannot delete an artifact, and every agent of the owner can read and update it.`;

export const ARTIFACT_UPDATE_DESCRIPTION = `Save a new version of an existing artifact: the content you give becomes the next version number and the earlier versions stay, so the owner's marks stay pinned to the version they were drawn on. Any agent of the owner may update any artifact of the owner, including one another agent made. The content replaces the whole page or document (send all of it, not a patch), at most 2 MB. The owner's open viewer reloads at once. Answers with the new version number and the link. ${LINK_TEXT} The title stays as it is unless you give a new one. It cannot change the kind (html or markdown), move the artifact to another project, delete a version or an artifact, or delete or answer marks. A link or id that is not one of the owner's artifacts is refused with "No such artifact".`;

export const ARTIFACT_READ_DESCRIPTION = `Read an artifact and the owner's marks on it: its title, kind, project, creator, latest version number, the content of the version asked (the latest by default) and the marks, each with its shape and place in the document's pixels, the version it was drawn on, the element under it (selector and text snippet) and the owner's comment. Use it when the owner gives you an artifact link or id, or says they marked something up. Any agent of the owner can read any artifact of the owner. It changes nothing: it does not mark anything as sent, and marks the owner attached to a chat message reach you with that message anyway, in the same format. unsentMarksOnly true shows only the marks not yet sent to any agent; left out or false, every mark of every version. A version the artifact does not have is refused, naming the versions it has. The content can be large (up to 2 MB). A board's link (/artifacts/boards/<id>) is refused here: read a board, with every frame's marks, with artifact_board_read, and one frame's content with this tool by the frame's own artifact id. ${LINK_TEXT}`;

export const ARTIFACT_BOARD_CREATE_DESCRIPTION = `Make an empty board: one canvas the owner pans and zooms like Figma, where several artifacts sit as frames side by side, each still its own artifact with its own versions, marks and link, and the owner marks any frame and chats about all of them from one panel. Use it to show several mockups together instead of one page each. Then put artifacts on it with artifact_create's board field or artifact_board_frames. title is 1 to ${ARTIFACT_TITLE_MAX} characters. projectId left out files it under your session's current project (none, if your session has none); null files it under no project; an id must be one of the owner's projects (list_projects). A board is stored in the hub, never in a project folder. Answers with the board's id and link. ${BOARD_LINK_TEXT} It cannot delete a board, and every agent of the owner can read and change it.`;

export const ARTIFACT_BOARD_FRAMES_DESCRIPTION = `Add, move, resize or remove frames on a board, in one call that is all-or-nothing: if any entry is refused nothing changes and the refusal names it. Applied in the order remove, move, add. add puts an existing artifact (id or link, from artifact_create; any artifact of the owner) on the board; ${PLACEMENT_TEXT}. An artifact is on a board at most once (adding one already there is refused) but may be on several boards. move changes the placement of a frame already on the board: give at least one of x, y, width, height per entry, the others keep their value; a frame not on the board is refused. remove takes the artifact off the board; the artifact itself, its versions and marks stay and it is not deleted. At most ${BOARD_FRAME_CALL_MAX} entries in each of add, move and remove, and at least one entry in all. The owner's open board updates at once. Answers with the board as it is now: every frame with its placement. To see a board's marks call artifact_board_read; to create a board, artifact_board_create. A board or artifact that is not one of the owner's is refused with "No such board" or "No such artifact". It cannot delete a board or an artifact, or rename a board.`;

export const ARTIFACT_BOARD_READ_DESCRIPTION = `Read a board: its title, link, project and every frame with its artifact id, title, kind, latest version, link, placement (x, y, width, height in canvas pixels) and the owner's marks on it that are not yet sent to an agent (each with its shape, place in the artifact's own pixels, the version it was drawn on, the element under it and the owner's comment, in the same format as artifact_read). Use it when the owner gives you a board link or id, or to see what is on a board before you place more. It changes nothing: it does not mark anything as sent, and marks the owner attached to a chat message reach you with that message anyway. It gives no content: read a frame's content, and all its marks including the sent ones, with artifact_read by the frame's artifact id. ${BOARD_LINK_TEXT} A board that is not one of the owner's is refused with "No such board"; an artifact link (/artifacts/<id>) is refused here, use artifact_read.`;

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

const coordinateField = z.number().finite();
const sizeField = z.number().finite().min(BOARD_FRAME_MIN).max(BOARD_FRAME_MAX);

const placementFields = (
  note: string,
): Record<'x' | 'y' | 'width' | 'height', z.ZodOptional<z.ZodNumber>> => ({
  x: coordinateField.optional().describe(`Left edge in canvas pixels, any finite number. ${note}`),
  y: coordinateField.optional().describe(`Top edge in canvas pixels, any finite number. ${note}`),
  width: sizeField
    .optional()
    .describe(`Width in canvas pixels, ${BOARD_FRAME_MIN} to ${BOARD_FRAME_MAX}. ${note}`),
  height: sizeField
    .optional()
    .describe(`Height in canvas pixels, ${BOARD_FRAME_MIN} to ${BOARD_FRAME_MAX}. ${note}`),
});

const boardField = z
  .string()
  .min(1)
  .max(2000)
  .describe(
    'The board: its id (a uuid) or its link, a path or URL ending /artifacts/boards/<id>, as artifact_board_create answered or as the owner pasted it',
  );

const boardCreateSchema = {
  title: titleField.describe(
    `What the owner sees in the Boards list, 1 to ${ARTIFACT_TITLE_MAX} characters`,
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
};

const boardFramesSchema = {
  board: boardField,
  add: z
    .array(
      z.object({
        artifact: artifactField,
        ...placementFields('Left out is placed for you, right of the rightmost frame'),
      }),
    )
    .max(BOARD_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Artifacts to put on the board, at most ${BOARD_FRAME_CALL_MAX}, each with an optional placement. Left out or empty: none added. An artifact already on the board is refused`,
    ),
  move: z
    .array(
      z.object({
        artifact: artifactField,
        ...placementFields('Left out keeps the frame as it is; give at least one of the four'),
      }),
    )
    .max(BOARD_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Frames to move or resize, at most ${BOARD_FRAME_CALL_MAX}, each already on the board and with at least one of x, y, width, height. Left out or empty: none moved`,
    ),
  remove: z
    .array(artifactField)
    .max(BOARD_FRAME_CALL_MAX)
    .optional()
    .describe(
      `Artifacts (id or link) to take off the board, at most ${BOARD_FRAME_CALL_MAX}, each already on it. The artifacts are not deleted. Left out or empty: none removed`,
    ),
};

const boardReadSchema = { board: boardField };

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
  board: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      "A board to place the new artifact on: its id or its link (/artifacts/boards/<id>), as artifact_board_create answered. Left out: the artifact is on no board. Refused when the board is not the owner's, and then no artifact is made",
    ),
  ...placementFields('Only with board; left out is placed for you, as the tool description says'),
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

const placementText = (placement: {
  x: number;
  y: number;
  width: number;
  height: number;
}): string => `x ${placement.x}, y ${placement.y}, ${placement.width}×${placement.height}`;

const boardText = (board: BoardAnswer): string => {
  const frames =
    board.frames.length === 0
      ? ['No frames yet.']
      : board.frames.flatMap((frame) => [
          `- Artifact ${frame.artifactId}: ${JSON.stringify(frame.title)} (${frame.kind}), latest version ${frame.latestVersion}, at ${placementText(frame.placement)}. Link: ${frame.link}`,
          ...(frame.marksText === ''
            ? []
            : [
                `  ${frame.markCount} unsent mark${frame.markCount === 1 ? '' : 's'}:`,
                ...frame.marksText.split('\n').map((line) => `  ${line}`),
              ]),
        ]);
  return [
    `Board ${board.id}: ${JSON.stringify(board.title)}`,
    `Link: ${board.link}`,
    `Project: ${board.projectName ?? 'none'}. ${board.frames.length} frame${board.frames.length === 1 ? '' : 's'}.`,
    '',
    ...frames,
  ].join('\n');
};

export const artifactBoardCreateTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof boardCreateSchema>> =>
  tool(
    'artifact_board_create',
    ARTIFACT_BOARD_CREATE_DESCRIPTION,
    boardCreateSchema,
    async (input) => {
      try {
        const made = await ops.artifactBoardCreate(input);
        return toolText(
          `Created board ${made.id}. Link: ${made.link}\nPut artifacts on it with artifact_create (board) or artifact_board_frames.`,
        );
      } catch (error) {
        return failure('Board not created', error);
      }
    },
  );

export const artifactBoardFramesTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof boardFramesSchema>> =>
  tool(
    'artifact_board_frames',
    ARTIFACT_BOARD_FRAMES_DESCRIPTION,
    boardFramesSchema,
    async (input) => {
      try {
        return toolText(`Board updated.\n${boardText(await ops.artifactBoardFrames(input))}`);
      } catch (error) {
        return failure('Board not changed', error);
      }
    },
  );

export const artifactBoardReadTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof boardReadSchema>> =>
  tool('artifact_board_read', ARTIFACT_BOARD_READ_DESCRIPTION, boardReadSchema, async (input) => {
    try {
      return toolText(boardText(await ops.artifactBoardRead(input)));
    } catch (error) {
      return failure('Board not read', error);
    }
  });

export const artifactCreateTool = (ops: HubOps): ReturnType<typeof tool<typeof createSchema>> =>
  tool('artifact_create', ARTIFACT_CREATE_DESCRIPTION, createSchema, async (input) => {
    try {
      const made = await ops.artifactCreate(input);
      const placed =
        made.placedOn === undefined
          ? ''
          : `\nPlaced on board ${made.placedOn.boardId} (${made.placedOn.boardLink}) at ${placementText(made.placedOn.placement)}.`;
      return toolText(
        `Created artifact ${made.id}, version ${made.version}. Link: ${made.link}${placed}\nThe owner can open it in the hub and mark it up; read the marks with artifact_read${made.placedOn === undefined ? '' : ' or artifact_board_read'}.`,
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
