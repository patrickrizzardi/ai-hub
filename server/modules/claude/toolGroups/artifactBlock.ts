/*
 * The artifact tools' shared text (artifact_create, artifact_update, artifact_read; tools/artifacts.ts),
 * said once here and not in each tool's description. Each section's `tools` list keys it to the tools
 * its sentences are true of (toolBlocks.ts).
 */
import { ARTIFACT_CONTENT_MAX_BYTES } from '../../../../shared/validation/Artifact';
import type { ToolBlock } from './toolBlocks';

const MIB = 1024 * 1024;

const WHAT_IT_IS = `An artifact is kept in the hub, never in a project folder: labelled frames (HTML or markdown pages) shown as tabs or side by side, saved as numbered versions. The owner marks the frames up (circles, arrows, freehand, pinned comments) and discusses them. Any agent of the owner can read and change any artifact of the owner, whoever made it. A link is the path /artifacts/<id>, which the owner opens in the hub. When the hub itself fails (a database error), the refusal says so and gives the error code with the failing part of its message.`;

const FRAME = `A frame has a label, a kind and its content, at most ${ARTIFACT_CONTENT_MAX_BYTES / MIB} MB. kind "html" shows in a sandboxed frame: scripts run, but the page cannot reach the hub's cookies or API and loads nothing from the hub, so give one self-contained document with inline CSS and JavaScript. kind "markdown" is rendered as markdown. The viewer scrolls a tall page inside a fixed-height area, so a page can be any height.`;

const ARTIFACT_GIVEN = `An artifact is given by its id (a uuid) or its link, a path or URL ending /artifacts/<id>; an old board link, /artifacts/boards/<id>, works too. One that is not the owner's is refused with "No such artifact".`;

export const artifactBlock: ToolBlock = {
  id: 'artifactTools',
  version: 1,
  sections: [
    { tools: ['artifact_create', 'artifact_update', 'artifact_read'], text: WHAT_IT_IS },
    { tools: ['artifact_create', 'artifact_update'], text: FRAME },
    { tools: ['artifact_update', 'artifact_read'], text: ARTIFACT_GIVEN },
  ],
};
