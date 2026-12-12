import type { ReactElement, ReactNode } from 'react';
import { Fragment } from 'react';

interface Crumb {
  readonly label: string;
  /** Goes to that level; the last crumb is where you are and has none. */
  readonly onSelect?: () => void;
  /** A tag after the label, such as the "observer" badge. */
  readonly badge?: ReactNode;
}

/**
 * Where you are in a nesting, such as conductor › executor › recon: the earlier levels dim and
 * clickable, the current one bold. `action` sits at the far right ("Open full").
 */
export const Breadcrumb = ({
  items,
  action,
}: {
  readonly items: ReadonlyArray<Crumb>;
  readonly action?: ReactNode;
}): ReactElement => (
  <nav aria-label="Breadcrumb" className="flex flex-none items-center gap-1.5 text-ui text-dim">
    <ol className="m-0 flex list-none items-center gap-1.5 p-0">
      {items.map((item, index) => {
        const last = index === items.length - 1;
        return (
          <Fragment key={`${index}:${item.label}`}>
            <li>
              {last ? (
                <>
                  <b aria-current="page" className="font-semibold text-fg">
                    {item.label}
                  </b>
                  {item.badge === undefined ? null : <span className="ml-2">{item.badge}</span>}
                </>
              ) : (
                <button
                  type="button"
                  onClick={item.onSelect}
                  className="border-0 bg-transparent p-0 text-dim hover:text-fg"
                >
                  {item.label}
                </button>
              )}
            </li>
            {last ? null : (
              <li aria-hidden="true" className="text-faint">
                ›
              </li>
            )}
          </Fragment>
        );
      })}
    </ol>
    {action === undefined ? null : (
      <span className="ml-auto flex items-center gap-1 text-label">{action}</span>
    )}
  </nav>
);
