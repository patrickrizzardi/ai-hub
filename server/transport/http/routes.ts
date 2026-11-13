import type { YinzerFlow } from 'yinzerflow';
import { registerAccountRoutes } from './accounts';
import { registerAgentRoutes } from './agents';
import { registerAuthRoutes } from './auth';
import type { AuthRouteOptions } from './auth';
import { registerBoardRoutes } from './board';
import { registerEditorRoutes } from './editor';
import { registerHealthRoutes } from './health';
import { registerHubSuggestionRoutes } from './hubSuggestions';
import { registerImageRoutes } from './images';
import { registerLessonRoutes } from './lessons';
import { registerLibraryChangeRoutes } from './libraryChanges';
import { registerModelCallRoutes } from './modelCalls';
import { registerNoteCleanupRoutes } from './noteCleanups';
import { registerNoteRoutes } from './notes';
import { registerPlanLimitRoutes } from './planLimits';
import { registerOrgRoutes } from './org';
import { registerProjectRoutes } from './projects';
import { registerQuestionRoutes } from './questions';
import { registerRoleRoutes } from './roles';
import { registerRunbookRoutes } from './runbooks';
import { registerRuleRoutes } from './rules';
import { registerSecretRoutes } from './secrets';
import { registerServiceRoutes } from './services';
import { registerSessionRoutes } from './sessions';
import { registerSettingsRoutes } from './settings';
import { registerToolchainRoutes } from './toolchains';
import { registerToolRoutes } from './tools';
import { registerUsageStatsRoutes } from './usageStats';
import { registerWorktreeRoutes } from './worktrees';

// Every resource mounts under one group so the API shares a prefix. Authentication is not the
// group's job: requireUser is a global hook (hooks/index.ts) that covers every route but the ones
// it names as public.
export const registerRoutes = (app: YinzerFlow, auth: AuthRouteOptions): void => {
  app.group('/api/v1', (api) => {
    registerHealthRoutes(api);
    registerAuthRoutes(api, auth);
    registerRuleRoutes(api);
    registerRunbookRoutes(api);
    registerNoteRoutes(api);
    registerNoteCleanupRoutes(api);
    registerRoleRoutes(api);
    registerToolRoutes(api);
    registerAgentRoutes(api);
    registerProjectRoutes(api);
    registerSessionRoutes(api);
    registerImageRoutes(api);
    registerQuestionRoutes(api);
    registerModelCallRoutes(api);
    registerPlanLimitRoutes(api);
    registerUsageStatsRoutes(api);
    registerSettingsRoutes(api);
    registerSecretRoutes(api);
    registerAccountRoutes(api);
    registerOrgRoutes(api);
    registerLibraryChangeRoutes(api);
    registerBoardRoutes(api);
    registerLessonRoutes(api);
    registerHubSuggestionRoutes(api);
    registerWorktreeRoutes(api);
    registerServiceRoutes(api);
    registerToolchainRoutes(api);
    registerEditorRoutes(api);
  });
};
