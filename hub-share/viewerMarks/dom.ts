export const makeElement = (
  tag: string,
  className: string,
  text: string | null,
  parent: Element | null,
): HTMLElement => {
  const made = document.createElement(tag);
  if (className !== '') {
    made.className = className;
  }
  if (text !== null) {
    made.textContent = text;
  }
  if (parent !== null) {
    parent.append(made);
  }
  return made;
};

export const makeSvgElement = (
  name: string,
  attributes: Record<string, string | number>,
  parent: Element,
): SVGElement => {
  const made = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [attribute, value] of Object.entries(attributes)) {
    made.setAttribute(attribute, String(value));
  }
  parent.append(made);
  return made;
};

export const reportFailure = (error: unknown): void => {
  console.error('The marks layer failed', error);
};
