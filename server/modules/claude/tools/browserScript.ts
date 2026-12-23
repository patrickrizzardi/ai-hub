import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ACTION_TIMEOUT_MS,
  DRIVE_ROLES,
  SCRIPT_DEFAULT_DWELL_MS,
  SCRIPT_EXPECT_TIMEOUT_MS,
  SCRIPT_MAX_DWELL_MS,
  SCRIPT_MAX_LATENCY_MS,
  SCRIPT_MAX_STEPS,
} from '../../browserDriver';
import type { ScriptStep } from '../../browserDriver';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { endText } from './browser';
import type { ScriptAnswer } from './browserOps';

const BROWSER_RUN_SCRIPT_DESCRIPTION = `Run a list of steps in a fresh browser drive in one call, at human pace, and store the take as the proof. The cursor glides to each element, keys are typed one at a time, each step waits for the screen to show its result, and the video starts on the first rendered page. Steps stop at the first one that fails; a step that finds nothing within ${ACTION_TIMEOUT_MS / 1000} seconds (${SCRIPT_EXPECT_TIMEOUT_MS / 1000} for expect) fails. Use browser_snapshot first to learn the names. It replaces the session's open drive, whose recording is discarded, so a script holds its own sign-in steps. On success the take is stored like browser_end_drive stores a drive, and the answer gives the artifact id and routes. On failure the answer gives the step number, why it failed, and what the page shows then as a snapshot and a screenshot; nothing is stored, so the pull request gets no proof from that run, and the next call starts clean. The network is not slowed unless latencyMs is set, which is only for a script that shows a loading state on purpose. Refused: a first step that is not go, an empty script, a URL outside the sandbox's app, more than ${SCRIPT_MAX_STEPS} steps and no free drive.`;

const targetInput = z.union([
  z.strictObject({ role: z.enum(DRIVE_ROLES), name: z.string().min(1).max(500) }),
  z.strictObject({ label: z.string().min(1).max(500) }),
  z.strictObject({ text: z.string().min(1).max(500) }),
]);

const stepInput = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('go'), url: z.string().min(1).max(2000) }),
  z.strictObject({ do: z.literal('click'), target: targetInput }),
  z.strictObject({
    do: z.literal('type'),
    target: targetInput,
    text: z.string().max(10_000),
    submit: z.boolean().optional().describe('true presses Enter after the text'),
  }),
  z.strictObject({
    do: z.literal('select'),
    target: targetInput,
    option: z.string().min(1).max(500).describe("The option's visible text"),
  }),
  z.strictObject({
    do: z.literal('press'),
    key: z.string().min(1).max(50).describe('A key name such as Enter, Escape or Control+a'),
  }),
  z.strictObject({ do: z.literal('expect'), target: targetInput }),
]) satisfies z.ZodType<ScriptStep>;

const scriptInput = {
  steps: z
    .array(stepInput)
    .min(1)
    .max(SCRIPT_MAX_STEPS)
    .describe(
      "The steps in order. A target names the element by exactly one of: role with its exact accessible name, a field's exact label, or its exact visible text",
    ),
  prNumber: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("The pull request this proves, in the session's project"),
  headSha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .optional()
    .describe("The worktree's commit, as git_log gives it"),
  latencyMs: z
    .number()
    .int()
    .min(0)
    .max(SCRIPT_MAX_LATENCY_MS)
    .optional()
    .describe('Milliseconds added to every network request; left out, none'),
  dwellMs: z
    .number()
    .int()
    .min(0)
    .max(SCRIPT_MAX_DWELL_MS)
    .optional()
    .describe(
      `Milliseconds the video rests on each step once its result shows; left out, ${SCRIPT_DEFAULT_DWELL_MS}`,
    ),
};

const warningLine = (warning: string | null): string =>
  warning === null ? '' : `\nWarning: ${warning}`;

const scriptSuccessText = (answer: Extract<ScriptAnswer, { ok: true }>): string =>
  `Script ran: ${answer.steps} steps in ${answer.seconds} s.\n${endText(answer.outcome)}${warningLine(answer.warning)}`;

const scriptFailureText = (answer: Extract<ScriptAnswer, { ok: false }>): string =>
  `Script failed at step ${answer.step} (${answer.stepText}): ${answer.reason}\nNothing was stored; the run is discarded.\nRoutes visited: ${answer.routes.length === 0 ? 'none' : answer.routes.join(' -> ')}.\n${answer.snapshot}${
    answer.png === null ? '\n[no screenshot could be taken]' : ''
  }${warningLine(answer.warning)}`;

interface ScriptToolResult {
  [field: string]: unknown;
  content: Array<
    { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
  >;
  isError?: boolean;
}

export const browserRunScriptTool = (ops: HubOps): ReturnType<typeof tool<typeof scriptInput>> =>
  tool(
    'browser_run_script',
    BROWSER_RUN_SCRIPT_DESCRIPTION,
    scriptInput,
    async ({ steps, prNumber, headSha, latencyMs, dwellMs }): Promise<ScriptToolResult> => {
      try {
        const answer = await ops.browser.runScript({
          steps,
          prNumber,
          headSha,
          latencyMs,
          dwellMs,
        });
        if (answer.ok) return toolText(scriptSuccessText(answer));
        return {
          content: [
            { type: 'text', text: scriptFailureText(answer) },
            ...(answer.png === null
              ? []
              : [{ type: 'image' as const, data: answer.png, mimeType: 'image/png' }]),
          ],
        };
      } catch (error) {
        return failure('Script not run', error);
      }
    },
  );
