/*
 * The text of a library item (rule or runbook) as it is stored and as it is injected. Stored text
 * is the injected text, so everything that measures or sends it goes through the functions here.
 */

// An opening or closing code fence: up to three spaces, then three or more backticks or tildes.
const fencePattern = /^ {0,3}(`{3,}|~{3,})/;

// A fence opened by `opening` closes on a line of the same character, at least as long, and
// nothing else on it.
const closesFence = (line: string, opening: string): boolean => {
  const marker = fencePattern.exec(line)?.[1];
  return (
    marker !== undefined &&
    marker.startsWith(opening.charAt(0)) &&
    marker.length >= opening.length &&
    line.trim() === marker
  );
};

/*
 * Whitespace normalization for markdown content, the form it is saved in: line endings become
 * "\n", a line holding only whitespace becomes empty, runs of empty lines shrink to one, and
 * empty lines are dropped from both ends. Inside a fenced code block nothing but the line endings
 * changes, since blank lines and trailing spaces there are the code. Trailing spaces on a text
 * line stay, because two of them are a markdown line break. Idempotent: normalizing normalized
 * text returns it unchanged, so the same text always measures the same.
 */
export const normalizeMarkdown = (text: string): string => {
  const out: Array<string> = [];
  let fence: string | null = null;
  let blankRun = false;

  for (const raw of text.replaceAll(/\r\n?/g, '\n').split('\n')) {
    if (fence !== null) {
      out.push(raw);
      if (closesFence(raw, fence)) fence = null;
      continue;
    }
    if (raw.trim() === '') {
      // the first empty line of a run is kept; the rest are dropped
      if (!blankRun) out.push('');
      blankRun = true;
      continue;
    }
    blankRun = false;
    out.push(raw);
    fence = fencePattern.exec(raw)?.[1] ?? null;
  }

  // a leading or trailing empty line of the text; an unclosed fence's trailing lines go too
  while (out[0] === '') out.shift();
  while (out.at(-1)?.trim() === '') out.pop();
  return out.join('\n');
};

/*
 * A header: the name and description of a rule or runbook as the agent sees them when only the
 * header is up front. One list item, so a group of headers reads as a list. The header token
 * count is measured on this exact string.
 */
export const renderHeader = (item: { name: string; description: string }): string =>
  `- **${item.name}**: ${item.description}`;

/*
 * A rule in full: its name as a heading, then its whole content, as the agent sees a rule whose
 * content is up front. A rule's content token count is measured on this exact string, so the
 * stored count includes the name and goes stale when the name changes (migration 18).
 */
export const renderRule = (rule: { name: string; content: string }): string =>
  `### ${rule.name}\n\n${rule.content}`;
