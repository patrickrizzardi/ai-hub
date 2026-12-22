import { makeElement, makeSvgElement } from './dom';

export type ToolName = 'interact' | 'circle' | 'arrow' | 'freehand' | 'pin';

export interface Toolbar {
  setTool: (tool: ToolName) => void;
  setUsable: (usable: boolean, reason: string) => void;
  restrictTo: (only: ToolName, saying: string) => void;
}

interface ToolEntry {
  tool: ToolName;
  label: string;
  key: string;
  iconPath: string;
  iconFill: boolean;
}

const buildToolButton = (
  entry: ToolEntry,
  onPick: (tool: ToolName) => void,
  parent: Element,
): HTMLButtonElement => {
  const button = makeElement('button', 's', null, parent) as HTMLButtonElement;
  button.type = 'button';
  button.title = `${entry.label} (${entry.key})`;
  button.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-label', `${entry.label} (${entry.key})`);
  const icon = makeSvgElement(
    'svg',
    { class: 'ico', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    button,
  );
  makeSvgElement(
    'path',
    entry.iconFill
      ? { d: entry.iconPath, fill: 'currentColor' }
      : {
          d: entry.iconPath,
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': 1.4,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
    icon,
  );
  makeElement('span', 'lbl', entry.label, button);
  makeElement('kbd', '', entry.key, button);
  button.addEventListener('click', () => onPick(entry.tool));
  return button;
};

export const buildToolbar = (
  container: HTMLElement,
  onPick: (tool: ToolName) => void,
  say: string,
): Toolbar => {
  const entries: Array<ToolEntry> = [
    {
      tool: 'interact',
      label: 'Interact',
      key: 'V',
      iconPath: 'M3 2l9 5-4 1.2L6.5 13z',
      iconFill: false,
    },
    {
      tool: 'circle',
      label: 'Circle',
      key: 'O',
      iconPath: 'M2 8a6 4.5 0 1 0 12 0a6 4.5 0 1 0 -12 0',
      iconFill: false,
    },
    { tool: 'arrow', label: 'Arrow', key: 'A', iconPath: 'M3 13 13 3M7 3h6v6', iconFill: false },
    {
      tool: 'freehand',
      label: 'Freehand',
      key: 'F',
      iconPath: 'M2 11c2-5 4-5 5-2s3 3 7-4',
      iconFill: false,
    },
    { tool: 'pin', label: 'Comment', key: 'C', iconPath: 'M8 14 3.5 6.5h9z', iconFill: true },
  ];
  container.replaceChildren();
  const group = makeElement('div', 'seg', null, container);
  group.setAttribute('role', 'toolbar');
  group.setAttribute('aria-label', 'Markup tools');
  const buttons = new Map<ToolName, HTMLButtonElement>();
  for (const entry of entries) {
    buttons.set(entry.tool, buildToolButton(entry, onPick, group));
  }
  const saying = makeElement('span', 'say', say, container);
  return {
    setTool: (picked) => {
      for (const [tool, button] of buttons) {
        button.classList.toggle('on', tool === picked);
        button.setAttribute('aria-pressed', String(tool === picked));
      }
    },
    setUsable: (usable, reason) => {
      for (const button of buttons.values()) {
        button.disabled = !usable;
      }
      saying.textContent = usable ? say : reason;
    },
    restrictTo: (only, sayingNow) => {
      for (const [tool, button] of buttons) {
        button.disabled = tool !== only;
      }
      saying.textContent = sayingNow;
    },
  };
};
