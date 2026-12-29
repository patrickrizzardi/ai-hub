import type { ToolBlock } from './toolBlocks';

const DISCUSS_FIRST = `Each call takes discussFirst: null asks the question as given. Fill it only when you need to discuss, or hold further talks with the owner, before the question is asked: your words are posted in chat as your reply, nothing is asked, the rest of the call is ignored, and every question call of yours (ask_user_question and plan_answer) is refused until the owner's next message. It is refused in a session another agent started or holds.`;

export const questionBlock: ToolBlock = {
  id: 'questionTools',
  version: 1,
  sections: [{ tools: ['ask_user_question', 'plan_answer'], text: DISCUSS_FIRST }],
};
