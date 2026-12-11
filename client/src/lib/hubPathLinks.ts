interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: Array<MarkdownNode>;
}

/** The first word of each in-app route (client/src/app/router.tsx). */
const hubRoutes = [
  'hub',
  'board',
  'scheduler',
  'inbox',
  'lessons',
  'notes',
  'artifacts',
  'sessions',
  'library',
  'org',
  'projects',
  'usage',
  'settings',
];

/**
 * A bare hub path in prose, such as /projects/3/pulls/251 or /artifacts/<uuid>. It must start at a
 * word edge, so "src/projects/x", "https://host/projects/3" and "~/org" are not hub paths; a dot or
 * dash ends it, so sentence punctuation stays outside the link.
 */
const hubPath = new RegExp(
  String.raw`(?<![\w/.:~-])/(?:${hubRoutes.join('|')})(?:/[\w-]+(?:\.[\w-]+)*)*(?:\?[\w=&%-]+)?(?![\w/])`,
  'g',
);

const splitIntoLinks = (text: string): Array<MarkdownNode> | null => {
  const parts: Array<MarkdownNode> = [];
  let cursor = 0;
  for (const match of text.matchAll(hubPath)) {
    if (match.index > cursor) {
      parts.push({ type: 'text', value: text.slice(cursor, match.index) });
    }
    parts.push({ type: 'link', url: match[0], children: [{ type: 'text', value: match[0] }] });
    cursor = match.index + match[0].length;
  }
  if (parts.length === 0) {
    return null;
  }
  if (cursor < text.length) {
    parts.push({ type: 'text', value: text.slice(cursor) });
  }
  return parts;
};

const linkPaths = (node: MarkdownNode): void => {
  if (node.type === 'link' || node.children === undefined) {
    return;
  }
  node.children = node.children.flatMap((child) =>
    child.type === 'text' ? (splitIntoLinks(child.value ?? '') ?? [child]) : [child],
  );
  for (const child of node.children) {
    linkPaths(child);
  }
};

/**
 * A remark plugin that makes a bare hub path in a message a link to that page. Code (inline and
 * fenced) and text already inside a link are left as written.
 */
export const hubPathLinks =
  (): ((tree: MarkdownNode) => void) =>
  (tree: MarkdownNode): void => {
    linkPaths(tree);
  };

const newTabPath = /^\/(?:artifacts\/[\w-]+|projects\/\d+\/pulls\/\d+)(?:[?#]|$)/;

export const opensInNewTab = (path: string): boolean => newTabPath.test(path);

export const openInNewTab = (path: string): void => {
  window.open(path, '_blank', 'noopener,noreferrer');
};
