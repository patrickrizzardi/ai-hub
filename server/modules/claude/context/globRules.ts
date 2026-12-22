import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { renderPromptRule } from '../../library/promptText';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { RunOptions } from '../execute';
import { hubPathOf } from '../../sandbox/worktreeMount';
import { wordsOfBashCommand } from './bashPaths';

// A '/*' comment cannot hold the glob examples below, so this header is line comments.
// The glob-triggered rules: each rule of the agent whose trigger is GLOB is sent once per session,
// the first time the agent reads, edits or writes a file, or names one in a Bash command, whose path
// matches one of its globs. The agent does nothing to get it and has no tool for it, and none of
// these rules is in the system prompt.
//
// Delivery is a PostToolUse hook on Read, Edit, Write and Bash, which the SDK calls in the hub
// process after each successful call (over its control channel, so the agent's sandbox does not
// change it).
// The text it returns reaches the model in the same turn, as its own message right after the tool
// result, and stays in the conversation from then on, so the cached prefix is never touched. Glob
// and Grep are not watched: they report a search directory and a list of names, not a file the
// agent touched. A Bash command names its files in free text, so each word of the command that is
// an existing file of the project counts as touched (a rule can fire for a file the command only
// reads); wildcards, variables, a `cd` and a deleted file are not followed.
//
// Matching: the touched path is taken relative to the project folder (`cwd`), and a path outside
// it matches nothing. Globs are relative to the project folder too, in Bun.Glob's syntax: `*` is
// any run of characters within one path segment, `**` any number of segments, `?` one character,
// `[abc]` one of a set, `{a,b}` either alternative. `**/*.ts` matches a .ts file at any depth,
// one at the project root included; `*.ts` matches only at the root. A rule fires when the path
// matches any one of its globs.
//
// Once per session: whether a session was sent a rule is a database row, not memory, since a
// resumed session runs in a new process. `record` writes the rows and returns the ids it wrote,
// and only those rules are sent, so two tool calls at once, or a resume, cannot send a rule twice.
// When recording fails nothing is sent and the failure is logged: the turn goes on, and the rule
// is sent at the next matching call that records it.
//
// Text: each rule as renderPromptRule renders it, the same text an ALWAYS rule is sent as and its
// contentTokens is measured on. Several rules matched by one call are joined by a blank line, in
// name order. A rule edited after it was sent is not sent again in that session: the copy already
// in the conversation stays, and a second one would only add to every later call.

type GlobbedRule = Pick<RuleAttributes, 'id' | 'userId' | 'name' | 'content' | 'trigger'>;

// Records each rule as sent in the session and returns the ids this call recorded; throws when
// nothing could be recorded. sessions/ruleInjections.ts is the database one.
export type RecordInjections = (
  sessionId: string,
  rules: Array<Pick<RuleAttributes, 'id' | 'userId'>>,
) => Promise<Set<number>>;

interface CompiledRule {
  rule: GlobbedRule;
  globs: Array<Bun.Glob>;
}

type GlobTrigger = Extract<RuleAttributes['trigger'], { by: 'GLOB' }>;

// The rules this hook sends: the ones whose trigger is GLOB. The context breakdown lists the same
// rules as on demand through this one test.
export const isGlobRule = <T extends { trigger: RuleAttributes['trigger'] }>(
  rule: T,
): rule is T & { trigger: GlobTrigger } => rule.trigger.by === triggerBy.GLOB;

const MATCHER = 'Read|Edit|Write|Bash';

const projectPathOf = (filePath: string, cwd: string): string | null => {
  const path = relative(cwd, resolve(cwd, hubPathOf(cwd, filePath)));
  if (path === '' || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return null;
  return path;
};

const isExistingFile = (path: string, cwd: string): boolean => {
  try {
    return statSync(resolve(cwd, path)).isFile();
  } catch {
    return false;
  }
};

const touchedPaths = (toolName: string, toolInput: unknown, cwd: string): Array<string> => {
  if (typeof toolInput !== 'object' || toolInput === null) return [];
  if (toolName === 'Bash') {
    if (!('command' in toolInput) || typeof toolInput.command !== 'string') return [];
    return wordsOfBashCommand(toolInput.command)
      .map((word) => projectPathOf(word, cwd))
      .filter((path): path is string => path !== null && isExistingFile(path, cwd));
  }
  if (!('file_path' in toolInput) || typeof toolInput.file_path !== 'string') return [];
  const path = projectPathOf(toolInput.file_path, cwd);
  return path === null ? [] : [path];
};

/*
 * The hooks that send the agent's GLOB rules, for RunOptions; null when it has none. `rules` may
 * hold rules of any trigger, all of one user, loaded as that user's own; only the GLOB ones are
 * used.
 */
export const globRules = (
  rules: Array<GlobbedRule>,
  cwd: string,
  record: RecordInjections,
): NonNullable<RunOptions['hooks']> | null => {
  const compiled: Array<CompiledRule> = rules
    .filter(isGlobRule)
    .map((rule) => ({ rule, globs: rule.trigger.globs.map((glob) => new Bun.Glob(glob)) }));
  if (compiled.length === 0) return null;

  const send: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse') return {};
    const paths = touchedPaths(input.tool_name, input.tool_input, cwd);
    const matched = compiled
      .filter(({ globs }) => paths.some((path) => globs.some((glob) => glob.match(path))))
      .map(({ rule }) => rule);
    if (matched.length === 0) return {};

    const recorded = await record(input.session_id, matched).catch((error: unknown) => {
      console.error(`Recording glob rules for session ${input.session_id} failed`, error);
      return new Set<number>();
    });
    // plain string order, not localeCompare: what is sent must not depend on the locale
    const fresh = matched
      .filter((rule) => recorded.has(rule.id))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (fresh.length === 0) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: fresh.map(renderPromptRule).join('\n\n'),
      },
    };
  };

  return { PostToolUse: [{ matcher: MATCHER, hooks: [send] }] };
};
