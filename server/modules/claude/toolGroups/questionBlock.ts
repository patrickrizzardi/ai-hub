import type { ToolBlock } from './toolBlocks';

const DISCUSS_FIRST = `Each call takes discussFirst; leave it out to ask the question as given (empty, blank, null and the text "null" count as left out). Fill it only when you need to discuss, or hold further talks with the owner, before the question is asked: your words are posted in chat as your reply, nothing is asked, the rest of the call is ignored, and every question call of yours (ask_user_question and plan_answer) is refused until the owner replies. It is refused in a session another agent started or holds.`;

export const questionBlock: ToolBlock = {
  id: 'questionTools',
  version: 2,
  sections: [{ tools: ['ask_user_question', 'plan_answer'], text: DISCUSS_FIRST }],
};
