import type { LibraryRef } from './contract';

// A remote MCP server of the caller's user's as read_tools lists it: where it is and the tool names
// its last Test found (empty when it was never tested or the last Test failed). Never its key.
export interface LibraryMcpServerEntry extends LibraryRef {
  url: string;
  toolNames: Array<string>;
}
