/*
 * What an agent is told about text the owner reads. The client shows it through its one markdown
 * renderer (client/src/components/ui/Markdown.tsx): task notes, a blocked card's reason (the
 * Approve request included), a plan's paragraphs and body, the body of a pull request or issue that
 * waits for approval, the question of an ask_user_question card (its options and the owner's answer
 * too, inline), and what a planning session writes for the owner's read-back, approach pick and
 * draft. The four properties are the owner's own: concise with nothing lost, worded for clarity,
 * ordered for readability, structured for readability. Shared by the descriptions of the tools that
 * write those fields and by the questions a planning session asks its planner.
 */

// For a tool's description: the markdown that works, and the four properties in full.
export const OWNER_MARKDOWN =
  'Write for the owner, who reads it rendered as markdown: headings, bold, italics, lists, tables, blockquotes, code blocks and links work; underline and raw HTML do not (HTML shows as code), and an image written in the markdown is not loaded: to show one, use share_image, which shows it in the session chat, not inside this text. Concise with nothing lost: compress the wording, never drop a fact, number, condition or decision. Worded for clarity: plain words, one meaning to a sentence. Ordered for readability: the answer, decision or ask first, then the reasons, then detail. Structured for readability: one idea per paragraph, none over about four sentences; parallel facts as a list or table; headings once it runs past about 40 lines; commands, paths and exact strings in a fenced code block; bold for the one thing a skimmer must not miss; a quoted line as a blockquote.';

// For a field's `describe`: the same four, in one sentence.
export const OWNER_MARKDOWN_FIELD =
  'Markdown the owner reads rendered (no underline; show an image with share_image, not here): concise with nothing lost, worded for clarity, ordered for readability (answer, decision or ask first, then reasons, then detail), structured for readability (short paragraphs, lists for parallel facts, code blocks for commands and paths)';

// For text that asks the owner to decide.
export const OWNER_ASK =
  'For an ask or approval request, state what is being decided first, then list the options with the recommended one first.';
