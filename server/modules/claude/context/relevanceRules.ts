import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { renderRule } from '../../../../shared/utils/libraryText';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { Embedder } from '../../relevance/embedder';
import { findRelevantRules } from '../../relevance/findRelevantRules';
import type { RuleVectors } from '../../relevance/findRelevantRules';
import type { RunOptions } from '../execute';
import type { RecordInjections } from './globRules';

// A '/*' comment cannot hold the quoted prompt below, so this header is line comments.
// The relevance-triggered rules: each rule of the agent whose trigger is RELEVANCE is sent, once
// per session, on the turn whose user message it is relevant to. Nothing of these rules is up
// front: not in the system prompt, and not in the conversation until a message calls for one. The
// agent does nothing to get a rule and has no tool for it.
//
// Delivery is a UserPromptSubmit hook, which the SDK calls in the hub process (over its control
// channel, so the agent's sandbox does not change it) before the message reaches the model. The
// text it returns is stored in the conversation as an attachment of that turn, right after the
// message, and stays there from then on and on every resume, so the cached prefix, the system
// prompt, is never touched.
//
// The decision is findRelevantRules (relevance/findRelevantRules.ts, which also says what makes
// a rule match and why a rule that must never be missed is an ALWAYS rule): the message is
// embedded and compared with the stored vectors of the agent's RELEVANCE rules. A rule that has no
// vectors yet (saved seconds ago, not yet embedded by the count worker) cannot match until it has.
//
// Once per session, as for glob rules: `record` writes the rows and returns the ids it wrote, and
// only those rules are sent (sessions/ruleInjections.ts), so a rule already in the conversation is
// not sent again, a resume included, and two messages at once cannot send a rule twice. A rule
// edited after it was sent is not sent again in that session either.
//
// Text: each rule as renderRule renders it, the same text an ALWAYS or GLOB rule is sent as and
// its contentTokens is measured on, several joined by a blank line in name order.
//
// A turn must never break because relevance failed: any failure here (the model not loading, the
// database, the record) is caught and logged, and the turn goes on with nothing added. A rule that
// failed to record is not sent, and is sent at the next message that matches it and records.
//
// Messages the user did not type (a task notification, a scheduled wake-up) are left alone.

type RelevantRule = Pick<RuleAttributes, 'id' | 'userId' | 'name' | 'content' | 'trigger'>;

export interface RelevanceDeps {
  embedder: Pick<Embedder, 'embedQuery' | 'recipe'>;
  // the stored vectors of these rules of the user, made with `recipe`
  loadVectors: (
    userId: number,
    ruleIds: Array<number>,
    recipe: string,
  ) => Promise<Array<RuleVectors>>;
  record: RecordInjections;
}

// The rules this hook sends: the ones whose trigger is RELEVANCE. The context breakdown lists the
// same rules as on demand through this one test.
export const isRelevanceRule = (rule: { trigger: RuleAttributes['trigger'] }): boolean =>
  rule.trigger.by === triggerBy.RELEVANCE;

// Prompt sources that are not a person's message.
const MACHINE_SOURCES: ReadonlySet<string> = new Set([
  'system',
  'loop_wakeup',
  'schedule_wakeup',
  'poll_event',
]);

/*
 * The hook that sends the agent's RELEVANCE rules, for RunOptions; null when it has none. `rules`
 * may hold rules of any trigger, all of one user, loaded as that user's own; only the RELEVANCE
 * ones are used.
 */
export const relevanceRules = (
  rules: Array<RelevantRule>,
  { embedder, loadVectors, record }: RelevanceDeps,
): NonNullable<RunOptions['hooks']> | null => {
  const relevant = rules.filter(isRelevanceRule);
  const [first] = relevant;
  if (first === undefined) return null;

  const textFor = async (sessionId: string, message: string): Promise<string | null> => {
    const vectors = await loadVectors(
      first.userId,
      relevant.map((rule) => rule.id),
      embedder.recipe,
    );
    const chosen = await findRelevantRules(message, vectors, embedder);
    const matched = relevant.filter((rule) => chosen.some(({ id }) => id === rule.id));
    if (matched.length === 0) return null;
    const recorded = await record(sessionId, matched);
    // plain string order, not localeCompare: what is sent must not depend on the locale
    const fresh = matched
      .filter((rule) => recorded.has(rule.id))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    return fresh.length === 0 ? null : fresh.map(renderRule).join('\n\n');
  };

  const send: HookCallback = async (input) => {
    if (input.hook_event_name !== 'UserPromptSubmit') return {};
    if (input.source !== undefined && MACHINE_SOURCES.has(input.source)) return {};
    try {
      const text = await textFor(input.session_id, input.prompt);
      if (text === null) return {};
      return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } };
    } catch (error) {
      console.error(`Matching relevance rules for session ${input.session_id} failed`, error);
      return {};
    }
  };

  return { UserPromptSubmit: [{ hooks: [send] }] };
};
