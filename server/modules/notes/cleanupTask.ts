/*
 * The first message of a notes cleanup session (sessions/hubNoteCleanup.ts): the hub's task for an
 * agent whose always-on notes are over budget. It stands on its own: it assumes the owner has
 * written no rules or runbooks and names none, only the note tools and propose_notes_cleanup.
 */
export const NOTES_CLEANUP_TITLE = 'Notes cleanup';

export const NOTES_CLEANUP_TASK = `The owner asked you to clean up your notes. The always-on notes you load are sent in every prompt and together they use more tokens than your budget allows, so the least useful ones should go or get cheaper.

What to do:
1. Call list_notes to see every note you can see: your own, those shared with a role you hold, and those shared with every agent. Each line gives its header tokens. Call read_note on a note whose header is not enough to judge it.
2. Find the always-on notes that are stale (no longer true: check what you can against the project), duplicate each other, or are rarely relevant. A note you cannot judge stays as it is.
3. Send your proposal in one call to propose_notes_cleanup. Each change is one of: archive a note; merge two or more notes into one new note (give its full text, which must keep every fact still worth keeping); or narrow a note (reach fewer agents, one project instead of every project, or relevance instead of always-on). Give each change a one-sentence reason.

Rules for this session:
- Nothing changes until the owner approves. propose_notes_cleanup only writes a proposal; create_note, update_note and delete_note are refused in this session.
- The owner approves or rejects the whole proposal, so list only changes you are confident about.
- You may list notes other agents wrote when they are among the notes you can see: the owner decides.
- If the owner rejects the proposal they may talk with you here and ask for another one: send it with propose_notes_cleanup again.
- If no note should change, say so in your reply and do not call the tool.`;
