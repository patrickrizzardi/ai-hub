import type { PointerEvent, ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { cx } from '@/lib/cx';

import { ReactionChips, ReactionStatus } from './ReactionFooter';
import { ReactMenu } from './ReactMenu';
import type { ReactionTarget } from './ReactionsContext';
import { useReactions } from './ReactionsContext';
import { targetKeyOf } from '../logic/reactions';

export const FooterReactions = ({ target }: { readonly target: ReactionTarget }): ReactElement => (
  <span className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-sans">
    <ReactMenu target={target} />
    <ReactionChips target={target} />
  </span>
);

export const ReactableText = ({
  target,
  children,
}: {
  readonly target: ReactionTarget | null;
  readonly children: ReactNode;
}): ReactElement => {
  const reactions = useReactions();
  const [tapped, setTapped] = useState(false);
  if (target === null || reactions === null) {
    return <>{children}</>;
  }
  const held = reactions.byTarget.get(targetKeyOf(target.kind, target.id)) ?? [];
  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === 'touch') {
      setTapped((was) => !was);
    }
  };
  return (
    <div
      data-tapped={tapped ? '' : undefined}
      onPointerUp={onPointerUp}
      className="group/react grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 @max-[620px]/pane:grid-cols-[minmax(0,1fr)]"
    >
      <div className="min-w-0">{children}</div>
      <div
        className={cx(
          'opacity-0 transition-opacity duration-[80ms] group-focus-within/react:opacity-100 group-hover/react:opacity-100 group-data-tapped/react:opacity-100',
          '@max-[620px]/pane:ml-6 @max-[620px]/pane:hidden @max-[620px]/pane:group-focus-within/react:block @max-[620px]/pane:group-data-tapped/react:block',
        )}
      >
        <ReactMenu target={target} />
      </div>
      {held.length === 0 ? null : (
        <div className="col-span-full ml-6 grid gap-1 pt-1 max-sm:ml-0">
          <ReactionChips target={target} />
          <ReactionStatus target={target} />
        </div>
      )}
    </div>
  );
};

const ReactableItem = ({
  target,
  name,
}: {
  readonly target: ReactionTarget;
  readonly name?: string | undefined;
}): ReactElement => (
  <div className="group/react grid min-w-0 gap-1">
    <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-small text-dim">
      {name === undefined ? null : <span className="font-mono text-meta">{name}</span>}
      <span className="opacity-0 transition-opacity duration-[80ms] group-focus-within/react:opacity-100 group-hover/react:opacity-100 @max-[620px]/pane:opacity-100">
        <ReactMenu target={target} />
      </span>
      <ReactionChips target={target} />
    </div>
    <ReactionStatus target={target} />
  </div>
);

export const ReactableItems = ({
  kind,
  items,
}: {
  readonly kind: 'image' | 'file';
  readonly items: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}): ReactElement | null => {
  const reactions = useReactions();
  if (reactions === null) {
    return null;
  }
  return (
    <div className="grid min-w-0 gap-0.5 pt-0.5 pl-6 max-sm:pl-0">
      {items.map((item) => (
        <ReactableItem
          key={item.id}
          target={{ kind, id: item.id }}
          name={items.length > 1 ? item.name : undefined}
        />
      ))}
    </div>
  );
};
