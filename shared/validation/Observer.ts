import type { HubToolName } from './Claude';

/*
 * Observer lines (an observe line in shared/validation/Org.ts; server/modules/observers/). The one
 * hub tool an observer session is served: suggest, granted by an observe line out of the agent's
 * seat and usable only in a session of mode 'observe'.
 */
export const OBSERVER_TOOL = 'mcp__hub__suggest' satisfies HubToolName;

// The longest suggestion; a suggestion is a short note, not a report.
export const SUGGESTION_MAX = 4000;
