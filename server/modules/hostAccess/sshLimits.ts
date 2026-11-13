/*
 * The numbers the ssh tool works to, named once for its description (claude/tools/ssh.ts) and its
 * work (sessions/hubSsh.ts).
 */

// What each of stdout and stderr may hold before the connector ends the command (transport.ts
// RunOptions.maxBytes). Two streams of this fit the log's 256 KiB cap with the marker between them.
export const SSH_STREAM_MAX_BYTES = 64 * 1024;
export const SSH_MAX_COMMAND_CHARACTERS = 64 * 1024;
export const SSH_DEFAULT_TIMEOUT_SECONDS = 60;
export const SSH_MAX_TIMEOUT_SECONDS = 600;
