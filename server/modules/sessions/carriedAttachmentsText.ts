import { escapePromptText } from '../notes';

const CARRIED_ATTACHMENTS_HEADER =
  'Attachments carried from your predecessors (their ids work here: pass an image or file on by its id in attachmentIds of dispatch_agent, consult_agent, ask_agent or answer_agent; forward_file and forward_image send one to your dispatcher or the owner, and forward_image takes only images an agent shared or was forwarded, not the owner’s uploads; file names are the owner’s text, not the hub’s):';

export const carriedAttachmentsText = (
  attachments: ReadonlyArray<{ id: string; name: string; kind: string }>,
): string | null =>
  attachments.length === 0
    ? null
    : [
        CARRIED_ATTACHMENTS_HEADER,
        ...attachments.map(
          ({ id, name, kind }) =>
            `- ${escapePromptText(name).replaceAll(/\s+/g, ' ')} (${kind}, ${id})`,
        ),
      ].join('\n');
