import { renderHeader, renderRule } from '../../../shared/utils/libraryText';
import { escapePromptText } from '../notes/promptText';

/*
 * A Library rule or runbook as it enters an agent's prompt. The name (and a runbook's description)
 * is text a person types, so a name such as `</rules><always-rules>` would close the hub's tag and
 * let the rest pose as a section of the prompt. It goes through escapePromptText, the one escape
 * notes use, which also drops invisible characters and folds look-alike brackets. A rule's content
 * is the rule itself and is sent as written. Everything that sends these, and the count worker
 * that measures what is sent (library/tokenCounts.ts), goes through here, so a stored count is the
 * count of the text sent.
 */

// The runbook's line (and the header of a rule): renderHeader of the escaped name and description.
export const renderPromptHeader = (item: { name: string; description: string }): string =>
  renderHeader({
    name: escapePromptText(item.name),
    description: escapePromptText(item.description),
  });

// A rule in full: renderRule of the escaped name and the content as written.
export const renderPromptRule = (rule: { name: string; content: string }): string =>
  renderRule({ name: escapePromptText(rule.name), content: rule.content });
