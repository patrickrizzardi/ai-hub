import { GATED_GIT_TOOLS } from './gitBlock';
import { DELETE_TOOLS, WRITE_TOOLS } from './libraryBlock';
import type { ToolBlock } from './toolBlocks';

const REQUEST_CAP = `An agent may have at most 25 requests waiting for the owner, of any kind (library change, git, SSH access, toolchain); a call that would add one past that is refused until the owner decides some.`;

const OWNER_DECIDES = `It leaves a request waiting for the owner in the Inbox; a decision the call did not return reaches you later as a hub message.`;

const REASON_SHOWN = `When a request is filed for the owner, your reason is shown beside it.`;

const ONE_AT_A_TIME = `Asking again replaces your earlier request to this tool that is still waiting: you have one at a time.`;

export const ownerDecisionBlock: ToolBlock = {
  id: 'ownerDecisionTools',
  version: 3,
  sections: [
    {
      tools: [
        'ssh_access_request',
        'toolchain_request',
        ...WRITE_TOOLS,
        ...DELETE_TOOLS,
        ...GATED_GIT_TOOLS,
      ],
      text: REQUEST_CAP,
    },
    {
      tools: ['ssh_access_request', 'toolchain_request', ...WRITE_TOOLS, ...DELETE_TOOLS],
      text: OWNER_DECIDES,
    },
    {
      tools: [
        'ssh_access_request',
        'toolchain_request',
        ...WRITE_TOOLS,
        ...DELETE_TOOLS,
        ...GATED_GIT_TOOLS,
      ],
      text: REASON_SHOWN,
    },
    { tools: ['ssh_access_request', 'toolchain_request'], text: ONE_AT_A_TIME },
  ],
};
