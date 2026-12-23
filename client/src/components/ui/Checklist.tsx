import type { ReactElement, ReactNode } from 'react';

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Array<HastNode>;
}

const classNames = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

export const isTaskItem = (node: HastNode | undefined): boolean =>
  node?.tagName === 'li' && classNames(node.properties?.['className']).includes('task-list-item');

const findCheckbox = (node: HastNode): HastNode | null => {
  for (const child of node.children ?? []) {
    if (child.tagName === 'input') {
      return child;
    }
    const nested = child.tagName === 'p' ? findCheckbox(child) : null;
    if (nested !== null) {
      return nested;
    }
  }
  return null;
};

export const isChecklist = (list: HastNode | undefined): boolean => {
  const items = (list?.children ?? []).filter((child) => child.tagName === 'li');
  return items.length > 0 && items.every(isTaskItem);
};

const DONE_PATH = 'M5 12.5l4.5 4.5L19 7.5';

const Mark = ({ done }: { done: boolean }): ReactElement =>
  done ? (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-4 fill-none stroke-ok stroke-[3.2] [stroke-linecap:round] [stroke-linejoin:round]"
    >
      <path d={DONE_PATH} />
    </svg>
  ) : (
    <span
      aria-hidden="true"
      className="size-[9px] rounded-full shadow-[inset_0_0_0_1.5px_var(--color-control-edge)]"
    />
  );

export const ChecklistItem = ({
  node,
  children,
}: {
  node: HastNode | undefined;
  children: ReactNode;
}): ReactElement => {
  const done = node !== undefined && findCheckbox(node)?.properties?.['checked'] === true;
  return (
    <li className="-ml-[1.375em] grid list-none grid-cols-[1.375em_minmax(0,1fr)] items-start">
      <span className="mt-[calc((1.6em-16px)/2)] grid size-4 place-items-center">
        <Mark done={done} />
      </span>
      <div className="min-w-0 [&>p+p]:mt-1">
        <span className="sr-only">{done ? 'Done: ' : 'Not done: '}</span>
        {children}
      </div>
    </li>
  );
};
