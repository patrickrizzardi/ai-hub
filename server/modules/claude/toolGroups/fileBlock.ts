/*
 * The text the file and image tools share (share_file, share_image, forward_file, forward_image;
 * tools/shareFile.ts, shareImage.ts, forwardFile.ts, forwardImage.ts), said once here and not in
 * each tool's description. Each section's `tools` list keys it to the tools its sentences are true
 * of (toolBlocks.ts).
 */
import type { ToolBlock } from './toolBlocks';

const NO_CAPTION = `It takes no caption: say in your reply what it is.`;

// share_file and share_image read the path with one confined read (images/share.ts readConfined)
const SHARE_SOURCE = `Save what you share first in a folder the hub reads: your working directory (a worktree or scratch folder you can write; a project's shared folder is read-only, so you cannot save there, though you can share one already in it), or your own /tmp or HOME folder. Something an MCP tool returned to you, which your runtime saves under your own run's \`tool-results\` folder (\`<resume dir>/projects/<workspace>/<session>/tool-results/\`, the path your runtime names, under /tmp/claude-resume-…), is shared as it is; no other file of that resume folder, and no other run's, is read. Give its path relative to your working directory, or absolute (/tmp/x, a path under your HOME, or the tool-results path). Anything that resolves outside those folders (a symlink included), a path that names no file, a folder or another non-regular file is refused, and so is any call while your session has no working directory to read from. The hub copies the bytes when you call, so changing or deleting the file afterwards changes nothing shown; your /tmp and HOME are removed when your run ends, so share from them before you finish. It answers at once, after the owner's chat already shows it.`;

// forward_file and forward_image share one route (sessions/hubForward.ts routeOf, targetOf)
const FORWARD_ROUTE = `It sends only up the chain, never to an agent you dispatched; to pass one down, or on with a message to another agent, give its id in attachmentIds of dispatch_agent, consult_agent, ask_agent or answer_agent. \`to\` is "dispatcher", the session that dispatched you, or "owner", the owner's main chat: the session at the top of your chain of dispatchers (a session the owner handed over to an agent is the top of its own chain). It is refused when you were not dispatched by an agent (you have no dispatcher), when you are the top of your chain yourself (the owner's chat already shows what you have), when the target is your own session, and when the target session no longer exists, has no agent, or was handed off to a successor (the refusal names it; forward to the successor's session another way). The hub stores a copy in the target session and sends the target a hub message, naming you and the copy's new id, that carries the copy as an attachment, so the owner sees it in that session's chat under the message. Your own copy stays. The message starts a run when the target is idle and goes into its running run otherwise; a paused target holds it until resumed; a target inside wait_for_agents is not interrupted and reads it when the wait returns. It answers at once with the target's session id and agent name and the copy's new id there, which the target can pass on again; it does not wait for the target to read it.`;

export const fileBlock: ToolBlock = {
  id: 'fileTools',
  version: 1,
  sections: [
    { tools: ['share_file', 'share_image', 'forward_file', 'forward_image'], text: NO_CAPTION },
    { tools: ['share_file', 'share_image'], text: SHARE_SOURCE },
    { tools: ['forward_file', 'forward_image'], text: FORWARD_ROUTE },
  ],
};
