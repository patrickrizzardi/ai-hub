import { renderPromptRule } from '../../library/promptText';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';

/*
 * The relevance-triggered rules: each rule of the agent whose trigger is RELEVANCE is sent, once
 * per session, with the user message it applies to. Nothing of these rules is up front: not in the
 * system prompt, and not in the conversation until a message calls for one. The agent does nothing
 * to get a rule and has no tool for it.
 *
 * The hub decides and sends, before the message reaches the agent (sessions/relevance.ts): a model
 * reads the rules' names and descriptions next to the message (relevance/picker.ts), and the rules
 * it picks that the session has not been sent yet are appended to the text the agent receives, as
 * one block after the user's own words (withRules). The block stays in the conversation from then
 * on, so the cached prefix, the system prompt, is never touched.
 *
 * Text: each rule as renderPromptRule renders it, the same text an ALWAYS or GLOB rule is sent as and
 * its contentTokens is measured on, several joined by a blank line in name order, inside <rules>
 * tags with one line saying where they came from.
 */

// The rules this kind sends: the ones whose trigger is RELEVANCE. The context breakdown lists the
// same rules as on demand through this one test.
export const isRelevanceRule = (rule: { trigger: RuleAttributes['trigger'] }): boolean =>
  rule.trigger.by === triggerBy.RELEVANCE;

const LEAD = 'The hub added these rules because they apply to the message above. Follow them.';

const OPEN = `<${PROMPT_TAGS.rules}>\n${LEAD}`;
const CLOSE = `</${PROMPT_TAGS.rules}>`;

// The message the agent receives: the user's text, then the rules in name order, if any.
export const withRules = (
  text: string,
  rules: Array<Pick<RuleAttributes, 'name' | 'content'>>,
): string => {
  if (rules.length === 0) return text;
  // plain string order, not localeCompare: what is sent must not depend on the locale
  const byName = [...rules].sort((a, b) => (a.name < b.name ? -1 : 1));
  return [text, OPEN, ...byName.map(renderPromptRule), CLOSE].join('\n\n');
};

// The user's own words out of a message withRules built, and whether a block was cut off: the
// block is the hub's, appended after the user's text, so a history view must not show it as
// something the user wrote. Text that does not end in a block is returned as it is.
export const withoutRules = (text: string): { text: string; rulesAdded: boolean } => {
  const start = text.lastIndexOf(`\n\n${OPEN}\n\n`);
  if (start === -1 || !text.endsWith(`\n\n${CLOSE}`)) return { text, rulesAdded: false };
  return { text: text.slice(0, start), rulesAdded: true };
};

// What the block adds around one rule beyond the rule's own text, for the context breakdown: the
// opening (tag and lead line) and the closing tag, plus the blank lines joining the user's text,
// the opening, the rule and the closing, three of them.
export const RULES_BLOCK_TEXTS = [OPEN, CLOSE];
export const RULES_BLOCK_JOINS = 3;
