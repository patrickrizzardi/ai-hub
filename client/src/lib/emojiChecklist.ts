interface MarkdownNode {
  type: string;
  value?: string;
  checked?: boolean | null;
  children?: Array<MarkdownNode>;
}

const doneMark = /^(?:☑|✅|✔|✓)️?\s*/u;
const openMark = /^(?:☐|⬜|◻|□)️?\s*/u;

const markOf = (text: string): { checked: boolean; length: number } | null => {
  const done = doneMark.exec(text);
  if (done !== null) {
    return { checked: true, length: done[0].length };
  }
  const open = openMark.exec(text);
  return open === null ? null : { checked: false, length: open[0].length };
};

const firstText = (item: MarkdownNode): MarkdownNode | null => {
  const paragraph = item.children?.[0];
  const text = paragraph?.type === 'paragraph' ? paragraph.children?.[0] : undefined;
  return text?.type === 'text' ? text : null;
};

const adopt = (node: MarkdownNode): void => {
  if (node.type === 'listItem' && (node.checked === undefined || node.checked === null)) {
    const text = firstText(node);
    const mark = markOf(text?.value ?? '');
    if (text !== null && mark !== null) {
      node.checked = mark.checked;
      text.value = (text.value ?? '').slice(mark.length);
    }
  }
  for (const child of node.children ?? []) {
    adopt(child);
  }
};

export const emojiChecklist =
  (): ((tree: MarkdownNode) => void) =>
  (tree: MarkdownNode): void => {
    adopt(tree);
  };
