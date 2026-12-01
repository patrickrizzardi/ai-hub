import type { ReactElement, ReactNode, Ref } from 'react';

/*
 * The frame both of the Lessons page's tabs draw their list in (docs/mockups/lessons-page-redesign.html):
 * one scrolling section, a row of filter chips over it, and the cards one under another. The Lessons
 * tab and the Hub suggestions tab share these so they cannot drift apart.
 */

/** The tab's one scrolling column; `ref` is the scroller, for a part that opens at its top. */
export const TabSection = ({
  label,
  children,
  ref,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLElement>;
}): ReactElement => (
  <section
    ref={ref}
    aria-label={label}
    className="grid min-h-0 flex-1 content-start gap-4 overflow-auto bg-bg px-6 pt-[18px] pb-12 max-[720px]:px-3.5 max-[720px]:pt-3.5 max-[720px]:pb-10"
  >
    {children}
  </section>
);

/** The status chips over the list; a phone's chips are taller (`filterChipPhone`), as the mockup draws them. */
export const FilterRow = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div role="group" aria-label="Filter" className="flex flex-wrap items-center gap-1.5">
    {children}
  </div>
);

export const filterChipPhone = 'max-[720px]:px-3 max-[720px]:py-3';

/** The cards of one list, a gap apart. */
export const CardList = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid gap-2.5">{children}</div>
);
