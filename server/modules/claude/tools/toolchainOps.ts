/*
 * The op behind the toolchain_request tool, part of HubOps (contract.ts).
 */

// What the toolchain_request op answers (sessions/toolchainRequests.ts): the text the agent reads.
// The request always waits in the owner's Inbox, so the call never holds for the decision.
export interface ToolchainRequestAnswer {
  changeId: number;
  text: string;
}

export interface ToolchainOps {
  // the toolchain_request tool: asks the owner to attach a toolchain version to the calling
  // session's own project (sessions/toolchainRequests.ts)
  toolchainRequest: (input: {
    toolchain: string;
    version: string;
    reason: string;
  }) => Promise<ToolchainRequestAnswer>;
}
