import type { SharedEmit } from './hubImages';
import type { HubCaller, HubOps, OpsMadeElsewhere } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { agentsOps } from './hubAgents';
import { holdersOps } from './hubHolders';
import { artifactOps } from './hubArtifacts';
import { boardOps } from './hubBoard';
import { apiDriveOps } from './hubApiDrive';
import { browserOps } from './hubBrowser';
import { gitOps } from './hubGit';
import { handOffOps } from './hubHandOff';
import type { MoveSession } from './hubGit';
import { libraryOps } from './hubLibrary';
import { libraryWriteOps } from './hubLibraryWrite';
import { noteCleanupOps } from './hubNoteCleanup';
import { noteToolOps } from './hubNotes';
import { ownerQuestionOps } from './ownerQuestions';
import { stepperOps } from './walkthroughs/ops';
import { orgOps } from './hubOrg';
import { planOps } from './hubPlan';
import { schedulerOps } from './hubScheduler';
import { shareOps } from './hubImages';
import { projectOps } from './hubProject';
import { reconOps } from './hubRecon';
import { servicesOps } from './hubServices';
import { sshOps } from './hubSsh';
import { sshFetchOps } from './hubSshFetch';
import { sshAccessRequestOps } from './sshAccessRequests';
import { toolchainRequestOps } from './toolchainRequests';
import { pauseOps } from './pause';
import { withOpenStepsNudge } from './openStepsNudge';
import { killOps } from './kill';

// Every hub op hubOps.ts leaves to the files that make them (claude/tools/contract.ts
// OpsMadeElsewhere), bound to the calling session; the type fails the build when one is missing.
// `move` is dispatch.ts moveSession bound to the session, handed in so this file does not import
// dispatch.ts, which imports it; `added` reports an image or file the session shared on its channel.
export const opsMadeElsewhere = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
  move: MoveSession,
  added: SharedEmit,
): Pick<HubOps, OpsMadeElsewhere> =>
  withOpenStepsNudge(
    {
      ...agentsOps(caller),
      ...holdersOps(caller),
      ...pauseOps(caller),
      ...killOps(caller, limits),
      ...orgOps(caller),
      ...libraryOps(caller),
      ...libraryWriteOps(caller),
      ...boardOps(caller),
      ...planOps(caller, limits),
      ...schedulerOps(caller),
      ...projectOps(caller, move),
      ...shareOps(caller, added),
      ...artifactOps(caller),
      ...handOffOps(caller),
      ...ownerQuestionOps(caller, limits),
      ...stepperOps(caller),
      ...gitOps(caller, limits, move),
      ...servicesOps(caller, limits),
      ...browserOps(caller),
      ...apiDriveOps(caller),
      ...sshOps(caller, limits),
      ...sshFetchOps(caller, limits),
      ...sshAccessRequestOps(caller, limits),
      ...toolchainRequestOps(caller),
      ...reconOps(caller),
      ...noteToolOps(caller, limits),
      ...noteCleanupOps(caller, limits),
    },
    caller,
  );
