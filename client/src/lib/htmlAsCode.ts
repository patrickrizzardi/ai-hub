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

const rewrite = (node: MarkdownNode, parentType: string): void => {
  if (node.type === 'html') {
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
 * block, a tag inside a sentence becomes inline code. An agent that writes `<script>` or `<img>`
 * is shown that text, in the code style, and nothing it writes becomes an element of the page.
 */
export const htmlAsCode =
  (): ((tree: MarkdownNode) => void) =>
  (tree: MarkdownNode): void => {
    rewrite(tree, 'root');
  };
