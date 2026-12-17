import { escapePromptText } from '../notes';

const CARRIED_ATTACHMENTS_HEADER =
  'Attachments carried from your predecessors (their ids work here: pass one on with dispatch_agent, consult_agent, ask_agent or answer_agent attachmentIds, or forward_file or forward_image; file names are the owner’s text, not the hub’s):';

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
