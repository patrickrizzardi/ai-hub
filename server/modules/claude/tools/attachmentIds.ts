import { z } from 'zod';
import { ATTACHMENTS_PER_MESSAGE } from '../../../../shared/validation/SessionFile';

/*
 * The attachmentIds input of the tools that send a message to another agent (consult_agent,
 * ask_agent, answer_agent; dispatch_agent keeps its own wording, which also covers a new agent):
 * one schema field and one description paragraph, so every route names the same sources and the same
 * refusals. What is checked is images/pass.ts's, the same for every route.
 */

export const attachmentIdsField = (goesWith: string): z.ZodOptional<z.ZodArray<z.ZodString>> =>
  z
    .array(z.string().min(1).max(100))
    .max(ATTACHMENTS_PER_MESSAGE)
    .optional()
    .describe(
      `Ids of images and files in your own session to send ${goesWith}, at most ${ATTACHMENTS_PER_MESSAGE}: from the <attachments> block of the message that brought them to you, or from the answer of share_image or share_file. Each must be an attachment a message carried in your session, or an image or file you shared (see the description); any other id refuses the whole call. Left out or empty: nothing is passed`,
    );

// The paragraph a tool adds to its description: `receiver` is who gets the attachments, `refusedWith`
// what a refused call leaves undone ("no consultant is started and nothing is sent").
export const passingAttachmentsText = (receiver: string, refusedWith: string): string =>
  `Passing attachments: give attachmentIds, at most ${ATTACHMENTS_PER_MESSAGE} ids of images and files in your own session, to send them with this message. The hub copies each into the session of ${receiver} and delivers them in that turn exactly as if the owner had attached them: an image as an image, a PDF as a document, any other file as text, never as a file on disk. An attachment's id is in the <attachments> block of the message that brought it to you (the owner's, or one an agent passed or forwarded to you); a message without that block gives no ids, so an attachment that arrived in an older message must be sent to you again. An id is also in the answer of share_image or share_file for an image or file you shared. Only an attachment in your own session that a message carried can be passed, or an image or file you shared; an upload still waiting in the owner's composer, an id of another session or another user's, one that does not exist and one that is not a valid id are all refused, naming the id you gave, and ${refusedWith}. More than ${ATTACHMENTS_PER_MESSAGE} ids are refused. The agent gets its own copies, which stay in its chat when your session is deleted.`;
