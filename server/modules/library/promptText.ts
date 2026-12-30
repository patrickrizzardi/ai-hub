import { renderHeader, renderRule } from '../../../shared/utils/libraryText';
import { escapePromptText } from '../notes/promptText';

export const renderPromptHeader = (item: { name: string; description: string }): string =>
  renderHeader({
    name: escapePromptText(item.name),
    description: escapePromptText(item.description),
  });

export const renderPromptRule = (rule: { name: string; content: string }): string =>
  renderRule({ name: escapePromptText(rule.name), content: rule.content });
