import { renderRule } from '../../../../shared/utils/libraryText';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { RuleAttributes } from '../../../../shared/validation/Rule';
import type { ContextPiece } from './piece';

/*
 * The always-on rules section: a fixed introduction, then every rule of the agent whose trigger is
 * ALWAYS, each in full (its name as a heading, then its content), ordered by name. A rule with any
 * other trigger is not part of this section, and an agent with no ALWAYS rule gets no section at all.
 *
 * Each rule is renderRule(rule), the same function the count worker measures a rule's
 * `contentTokens` on (library/tokenCounts.ts), so a stored count is the count of the text sent.
 * `tokens` is the sum of those stored counts. It leaves out the introduction and the blank lines
 * between rules, which are fixed hub text with no stored count: the introduction is `fixedText`,
 * and there is one blank line before every rule (after the introduction, then between rules).
 */

// Bump whenever the introduction or the layout changes, so a stored part names its text.
const VERSION = 1;

const INTRODUCTION =
  '## Rules\n\n' +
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
      text: [INTRODUCTION, ...byName.map(renderRule)].join('\n\n'),
    },
    label: 'Always-on rules',
    tokens: counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
    entries: byName.map(({ id, name, contentTokens }) => ({ id, name, tokens: contentTokens })),
    fixedText: INTRODUCTION,
    joins: byName.length,
  };
};
