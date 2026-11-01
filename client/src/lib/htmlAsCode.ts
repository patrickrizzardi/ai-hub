/** The few fields of a markdown syntax-tree node this plugin reads and rewrites. */
interface MarkdownNode {
  type: string;
  value?: string;
  lang?: string | null;
  children?: Array<MarkdownNode>;
}

/** Nodes whose children are words in a line, so raw HTML inside them is part of the sentence. */
const lineParents = new Set([
  'paragraph',
  'heading',
  'tableCell',
  'emphasis',
  'strong',
  'delete',
  'link',
]);

/**
 * A line that is one bare tag and nothing else, `<role>` or `</role>`: no attributes, at most three
 * spaces in (four would make it indented code). Agents mark the sections of a prompt this way.
 */
const bareTag = /^ {0,3}<\/?[A-Za-z][\w:-]*>\s*$/;

/** The HTML elements markdown starts its own blocks for (CommonMark's block kinds 1 and 6). */
const htmlBlockNames = new Set(
  (
    'address article aside base basefont blockquote body caption center col colgroup dd details ' +
    'dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 ' +
    'head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option ' +
    'p param pre script search section style summary table tbody td textarea tfoot th thead title ' +
    'tr track ul'
  ).split(' '),
);

const isSectionTag = (line: string): boolean => {
  if (!bareTag.test(line)) {
    return false;
  }
  const name = /<\/?([A-Za-z][\w:-]*)>/.exec(line)?.[1]?.toLowerCase() ?? '';
  return !htmlBlockNames.has(name);
};

/**
 * Puts a blank line on each side of a section tag on a line of its own, outside fenced code. In
 * markdown a line like `<role>` opens an HTML block that swallows every line after it up to the next
 * blank one, so an agent's tagged prompt came out as a dozen code blocks with its text inside them.
 * Set apart, the tag is a block of its own (shown as a tag label, below) and the text between the
 * tags is read as markdown again. Real HTML elements (`<div>`, `<script>`) are left as they are.
 */
export const separateSectionTags = (source: string): string => {
  let fence: string | null = null;
  const out: Array<string> = [];
  for (const line of source.split('\n')) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && opener !== undefined) {
      fence = opener;
    } else if (
      fence !== null &&
      line.trim().startsWith(fence) &&
      line.trim().replace(/[`~]/g, '') === ''
    ) {
      fence = null;
    } else if (fence === null && isSectionTag(line)) {
      out.push('', line.trim(), '');
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
};

const rewrite = (node: MarkdownNode, parentType: string): void => {
  if (node.type === 'html') {
    // a section tag set apart above: a small label in its own line, not a code block
    if (!lineParents.has(parentType) && isSectionTag((node.value ?? '').trim())) {
      node.type = 'paragraph';
      node.children = [{ type: 'inlineCode', value: (node.value ?? '').trim() }];
      delete node.value;
      return;
    }
    if (lineParents.has(parentType)) {
      node.type = 'inlineCode';
    } else {
      node.type = 'code';
      node.lang = 'html';
      node.value = (node.value ?? '').replace(/\n+$/, '');
    }
    return;
  }
  for (const child of node.children ?? []) {
    rewrite(child, node.type);
  }
};

/**
 * A remark plugin that turns raw HTML in markdown into code: a block of it becomes an `html` code
 * block, a tag inside a sentence becomes inline code, and a section tag on a line of its own
 * (`separateSectionTags`) becomes a line of inline code. An agent that writes `<script>` or `<img>`
 * is shown that text, in the code style, and nothing it writes becomes an element of the page.
 */
export const htmlAsCode =
  (): ((tree: MarkdownNode) => void) =>
  (tree: MarkdownNode): void => {
    rewrite(tree, 'root');
  };
