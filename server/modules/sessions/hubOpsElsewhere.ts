import type { HubCaller, HubOps, OpsMadeElsewhere } from '../claude/tools/contract';
import { agentsOps } from './hubAgents';
import { boardOps } from './hubBoard';
import { libraryOps } from './hubLibrary';
import { libraryWriteOps } from './hubLibraryWrite';
import { orgOps } from './hubOrg';
import { pauseOps } from './pause';

// Every hub op hubOps.ts leaves to the files that make them (claude/tools/contract.ts
// OpsMadeElsewhere), bound to the calling session; the type fails the build when one is missing.
export const opsMadeElsewhere = (
  caller: HubCaller & { agentId: number },
): Pick<HubOps, OpsMadeElsewhere> => ({
  ...agentsOps(caller),
  ...pauseOps(caller),
  ...orgOps(caller),
  ...libraryOps(caller),
  ...libraryWriteOps(caller),
  ...boardOps(caller),
});
