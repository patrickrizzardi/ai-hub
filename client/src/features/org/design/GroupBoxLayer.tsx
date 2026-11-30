import type { ReactElement } from 'react';

import { useCanvas } from '@/components/canvas/Canvas';
import { cx } from '@/lib/cx';

import type { GroupBox } from './groupBoxes';
import { GROUP_LABEL_H } from './groupBoxes';

interface GroupBoxLayerProps {
  readonly boxes: ReadonlyArray<GroupBox>;
  readonly selectedId: number | null;
  readonly onSelect: (groupId: number) => void;
}

/**
 * The labelled boxes behind the seats. They are drawn before the lines and the seats, so both sit
 * over them, and the box itself takes no pointer: a drag across it still selects seats, and only
 * the name is a button, which pans instead when Space is held or a button other than the primary
 * went down, like a seat. They are not in the scene lines route through, so a line crosses a box edge
 * as if it were not there.
 */
export const GroupBoxLayer = ({
  boxes,
  selectedId,
  onSelect,
}: GroupBoxLayerProps): ReactElement => {
  const canvas = useCanvas();
  return (
    <>
      {boxes.map((box) => {
        const selected = box.id === selectedId;
        return (
          <div
            key={box.id}
            data-group={box.id}
            style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
            className={cx(
              'pointer-events-none absolute rounded-control bg-surface/40 ring-1',
              selected ? 'ring-acc' : 'ring-line',
            )}
          >
            <button
              type="button"
              aria-pressed={selected}
              aria-label={`${box.name} group`}
              title={box.name}
              onPointerDown={(event) => {
                if (event.button === 0 && !canvas.panHeld()) {
                  event.stopPropagation();
                }
              }}
              onClick={() => onSelect(box.id)}
              style={{ height: GROUP_LABEL_H - 6 }}
              className={cx(
                'pointer-events-auto absolute top-1 left-2 max-w-[calc(100%-16px)] cursor-pointer truncate rounded-control border-0 bg-transparent px-1.5 text-label leading-none font-medium outline-none hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-acc',
                selected ? 'text-acc' : 'text-dim',
              )}
            >
              {box.name}
            </button>
          </div>
        );
      })}
    </>
  );
};
