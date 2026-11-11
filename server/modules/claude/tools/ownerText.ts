/*
 * What an agent is told about text the owner reads. The client shows it through its one markdown
 * renderer (client/src/components/ui/Markdown.tsx): task notes, a blocked card's reason (the
 * Approve request included), a plan's paragraphs and body, and the body of a pull request or
 * issue that waits for approval, and the question of an ask_user_question card (its options and the
 * owner's answer too, inline). Shared by the descriptions of the tools that write those fields.
 */

// The writing guidance for a tool description.
export const OWNER_MARKDOWN =
  'Write for the owner, who reads it rendered as markdown: headings, bold, italics, lists, tables, blockquotes, code blocks and links work; underline and raw HTML do not (HTML shows as code), and an image written in the markdown is not loaded: to show one, use share_image, which shows it in the session chat, not inside this text. Keep it concise with nothing lost (compress the wording, never drop a fact, number, condition or decision), worded clearly, and ordered with the answer, decision or ask first, then the reasons, then detail. One idea per paragraph, none over about four sentences; parallel facts as a list or table; headings once it runs past about 40 lines; commands, paths and exact strings in a fenced code block; bold for the one thing a skimmer must not miss; a quoted line as a blockquote.';

// The same, in a field's `describe`.
export const OWNER_MARKDOWN_FIELD =
  'Markdown the owner reads rendered, no underline: concise with nothing dropped, the answer, decision or ask first, then reasons, then detail; short paragraphs, lists for parallel facts, code blocks for commands and paths';

// For text that asks the owner to decide.
export const OWNER_ASK =
  'For an ask or approval request, state what is being decided first, then list the options with the recommended one first.';
