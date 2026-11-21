/*
 * Names the element under a mark: a CSS selector that finds it again and the start of its text.
 * The sandboxed frame builds the same answer from this very function (reporter.ts sends its
 * source into the page), so a mark's selector reads alike for HTML and for Markdown artifacts.
 *
 * It must stay self-contained: no import and no outside name is used inside, because its source
 * text is what the frame runs.
 */
export interface ElementDescription {
  readonly selector: string;
  readonly snippet: string;
}

/**
 * O(d * s) time for an element d levels deep with s siblings per level (d is capped at 6, so it is
 * O(s)), O(1) memory besides the answer.
 */
export const describeElement = (element: Element, root?: Element): ElementDescription => {
  const SELECTOR_MAX = 1000;
  const SNIPPET_MAX = 200;
  const DEPTH_MAX = 6;
  const safeName = /^[A-Za-z_][\w-]*$/;
  const document = element.ownerDocument;

  const partOf = (node: Element): { part: string; unique: boolean } => {
    const tag = node.tagName.toLowerCase();
    const { id } = node;
    if (id !== '' && safeName.test(id) && document.querySelectorAll(`#${id}`).length === 1) {
      return { part: `#${id}`, unique: true };
    }
    const classes = [...node.classList].filter((name) => safeName.test(name)).slice(0, 2);
    const own = tag + classes.map((name) => `.${name}`).join('');
    const parent = node.parentElement;
    if (parent === null) {
      return { part: own, unique: false };
    }
    const sameTag = [...parent.children].filter((child) => child.tagName === node.tagName);
    const order = sameTag.indexOf(node) + 1;
    return { part: sameTag.length > 1 ? `${own}:nth-of-type(${order})` : own, unique: false };
  };

  const parts: Array<string> = [];
  let node: Element | null = element;
  // `root` ends the climb: a Markdown artifact is drawn inside the hub's page, and the hub's own
  // elements above the artifact's must not reach the agent as if they were part of it
  while (node !== null && node !== root && parts.length < DEPTH_MAX) {
    const { part, unique } = partOf(node);
    parts.unshift(part);
    if (unique || node.tagName === 'BODY' || node.tagName === 'HTML') {
      break;
    }
    node = node.parentElement;
  }
  const snippet = element.textContent.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_MAX);
  return { selector: parts.join(' > ').slice(0, SELECTOR_MAX) || ':root', snippet };
};
