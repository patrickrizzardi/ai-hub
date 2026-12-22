import type {
  HookCallback,
  HookCallbackMatcher,
  HookEvent,
  HookInput,
  HookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import { invalidMarkerReason, readMarker } from './phases';
import type { SetupPhase } from './phases';
import { recordSetupCall } from './store';

const HOOK_TIMEOUT_SECONDS = 5;

interface MarkedCall {
  phase: SetupPhase;
  startedAt: Date;
}

const commandOf = (toolInput: unknown): { command: string; background: boolean } | null => {
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  if (!('command' in toolInput) || typeof toolInput.command !== 'string') return null;
  return {
    command: toolInput.command,
    background: 'run_in_background' in toolInput && toolInput.run_in_background === true,
  };
};

export interface ProofSetupHooks {
  before: HookCallback;
  after: HookCallback;
}

export const proofSetupCallbacks = (
  sessionId: string,
  now: () => Date = () => new Date(),
): ProofSetupHooks => {
  const pending = new Map<string, MarkedCall>();

  const decideBefore = (input: HookInput, toolUseId: string | undefined): HookJSONOutput => {
    if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash') return {};
    const call = commandOf(input.tool_input);
    if (call === null || call.background) return {};
    const marker = readMarker(call.command);
    if (marker.kind === 'none') return {};
    if (marker.kind === 'invalid') {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: invalidMarkerReason(marker.given),
        },
      };
    }
    if (toolUseId !== undefined) pending.set(toolUseId, { phase: marker.phase, startedAt: now() });
    return {};
  };

  const before: HookCallback = async (input, toolUseId) =>
    Promise.resolve(decideBefore(input, toolUseId));

  const record = async (
    input: { hook_event_name: string },
    toolUseId: string | undefined,
    isError: boolean,
  ): Promise<void> => {
    if (toolUseId === undefined) return;
    const marked = pending.get(toolUseId);
    if (marked === undefined) return;
    pending.delete(toolUseId);
    await recordSetupCall({
      sessionId,
      phase: marked.phase,
      toolUseId,
      startedAt: marked.startedAt,
      durationMs: now().getTime() - marked.startedAt.getTime(),
      isError,
    }).catch((error: unknown) => {
      console.error(
        `Session ${sessionId}: recording a ${input.hook_event_name} setup call failed`,
        error,
      );
    });
  };

  const after: HookCallback = async (input, toolUseId) => {
    if (input.hook_event_name === 'PostToolUse' && input.tool_name === 'Bash') {
      await record(input, toolUseId, false);
    } else if (input.hook_event_name === 'PostToolUseFailure' && input.tool_name === 'Bash') {
      await record(input, toolUseId, true);
    }
    return {};
  };

  return { before, after };
};

export const proofSetupHooks = (
  sessionId: string,
): Partial<Record<HookEvent, Array<HookCallbackMatcher>>> => {
  const { before, after } = proofSetupCallbacks(sessionId);
  return {
    PreToolUse: [{ matcher: 'Bash', hooks: [before], timeout: HOOK_TIMEOUT_SECONDS }],
    PostToolUse: [{ matcher: 'Bash', hooks: [after], timeout: HOOK_TIMEOUT_SECONDS }],
    PostToolUseFailure: [{ matcher: 'Bash', hooks: [after], timeout: HOOK_TIMEOUT_SECONDS }],
  };
};
