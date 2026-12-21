import { renderPromptRule } from '../../library/promptText';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import { wrapPart } from '../platformPrompt';
import { PROMPT_TAGS } from '../../../../shared/utils/promptTags';
import type { ContextPiece } from './piece';

/*
 * The always-on rules section: a fixed introduction, then every rule of the agent whose trigger is
 * ALWAYS, each in full (its name as a heading, then its content), ordered by name, all inside an
 * `always-rules` tag (wrapPart, platformPrompt.ts; not `rules`, which is the block a relevance rule
 * is appended to a message in, relevanceRules.ts). A rule with any other trigger is not part of
 * this section, and an agent with no ALWAYS rule gets no section at all.
 *
 * Each rule is renderPromptRule(rule), the same function the count worker measures a rule's
 * `contentTokens` on (library/tokenCounts.ts), so a stored count is the count of the text sent.
 * `tokens` is the sum of those stored counts. It leaves out the introduction, the blank lines
 * between rules and the tag's wrapper, which are fixed hub text with no stored count: the
 * introduction is `fixedText`, there is one blank line before every rule (after the introduction,
 * then between rules), and the wrapper is counted for `tag`.
 */

// Bump whenever the introduction, the layout or the tag changes, so a stored part names its text.
const VERSION = 2;

const TAG = PROMPT_TAGS.alwaysRules;

const INTRODUCTION =
  'These rules always apply. Follow every one of them for the whole session, in every reply and ' +
  'every action.';

type AlwaysRule = Pick<RuleAttributes, 'id' | 'name' | 'content' | 'trigger' | 'contentTokens'>;

export const alwaysRules = (rules: Array<AlwaysRule>): ContextPiece | null => {
  // plain string order, not localeCompare: what is sent must not depend on the locale
  const byName = rules
    .filter((rule) => rule.trigger.by === triggerBy.ALWAYS)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (byName.length === 0) return null;
  const counts = byName.map((rule) => rule.contentTokens);
  return {
    part: {
      source: 'alwaysRules',
      version: VERSION,
      ruleIds: byName.map((rule) => rule.id),
      text: wrapPart(TAG, [INTRODUCTION, ...byName.map(renderPromptRule)].join('\n\n')),
    },
    label: 'Always-on rules',
    tokens: counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
    entries: byName.map(({ id, name, contentTokens }) => ({ id, name, tokens: contentTokens })),
    fixedText: INTRODUCTION,
    tag: TAG,
    joins: byName.length,
  };
};
