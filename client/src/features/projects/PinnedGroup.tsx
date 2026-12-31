import type { ReactElement } from 'react';
import { useRef } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';

import type { Project } from '../library/api/types';
import {
  PinGlyph,
  PinGrip,
  PinGripGhost,
  PinToggle,
  PinToggleGhost,
  SaveFailedNotice,
} from './PinControls';
import type { PinEditing } from './usePinEditing';
import { usePinDrag } from './usePinDrag';
import type { ProjectRowProps } from './ProjectRow';
import { ProjectRow } from './ProjectRow';

export const groupHeading = 'flex min-h-[30px] items-center gap-1.5 px-2.5 pt-1.5 pb-0.5';
export const groupTitle = 'text-micro leading-none font-medium text-dim';
export const groupCount = 'font-mono text-micro leading-none text-faint';

const textButton =
  '-mr-1.5 ml-auto min-h-6 cursor-pointer rounded-control border-0 px-1.5 py-1 text-small leading-none font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc max-sm:min-h-10 pointer-coarse:min-h-10';

interface PinnedGroupProps {
  readonly pins: PinEditing;
  readonly rows: ReadonlyArray<Project>;
  readonly pinCount: number;
  readonly noMatchText: string;
  readonly rowProps: (project: Project) => ProjectRowProps;
  readonly headingId: string;
  readonly helpId: string;
  readonly register: (key: string) => (element: HTMLElement | null) => void;
  readonly focusAfterRender: (key: string) => void;
}

const Slot = ({ height }: { readonly height: number }): ReactElement => (
  <li
    aria-hidden="true"
    style={{ height }}
    className="my-0.5 rounded-control border border-dashed border-acc bg-acc-wash"
  />
);

const PinnedEmpty = ({
  pinCount,
  noMatchText,
  editing,
  onChoose,
}: {
  readonly pinCount: number;
  readonly noMatchText: string;
  readonly editing: boolean;
  readonly onChoose: () => void;
}): ReactElement =>
  pinCount === 0 ? (
    <div className="grid justify-items-start gap-1.5 px-2.5 pt-0.5 pb-3">
      <small className="text-label leading-[1.45] text-faint">
        Pin your main projects to keep them here, in the order you choose.
      </small>
      {editing ? null : (
        <Button variant="secondary" size="sm" className="text-small" onClick={onChoose}>
          Choose pins
        </Button>
      )}
    </div>
  ) : (
    <div className="grid px-2.5 pt-0.5 pb-3">
      <small className="text-label leading-[1.45] text-faint">{noMatchText}</small>
    </div>
  );

export const PinnedGroup = ({
  pins,
  rows,
  pinCount,
  noMatchText,
  rowProps,
  headingId,
  helpId,
  register,
  focusAfterRender,
}: PinnedGroupProps): ReactElement => {
  const listRef = useRef<HTMLUListElement>(null);
  const { drag, begin, clickWasADrag } = usePinDrag(listRef, (id, overIndex) => {
    pins.placeAt(id, overIndex);
    focusAfterRender(`grip:${id}`);
  });
  const { editing } = pins;
  const dragged = rows.find((project) => project.id === drag?.id);
  const resting = rows.filter((project) => project.id !== drag?.id);

  const rowOf = (project: Project, index: number): ReactElement => {
    const props = rowProps(project);
    return (
      <ProjectRow
        key={project.id}
        {...props}
        editingPins={editing}
        lookWhileMoving={pins.pickedId === project.id ? 'picked' : undefined}
        justPinned={pins.justPinnedId === project.id}
        leading={
          editing ? (
            <PinGrip
              name={project.name}
              index={index}
              count={rows.length}
              helpId={helpId}
              controlRef={register(`grip:${project.id}`)}
              onPointerDown={(event) => begin(event, project.id)}
              clickWasADrag={clickWasADrag}
              onKeyboardActivate={() => {
                pins.pickUpOrDrop(project.id);
                focusAfterRender(`grip:${project.id}`);
              }}
              onArrow={(direction) => {
                pins.nudge(project.id, direction);
                focusAfterRender(`grip:${project.id}`);
              }}
              onEscape={() => {
                const handled = pins.cancelPickUp();
                focusAfterRender(`grip:${project.id}`);
                return handled;
              }}
              onMove={(step) => {
                pins.move(project.id, step);
                focusAfterRender(step === 'unpin' ? 'done' : `grip:${project.id}`);
              }}
            />
          ) : undefined
        }
        trailing={
          editing ? (
            <PinToggle
              name={project.name}
              pinned
              controlRef={register(`pin:${project.id}`)}
              onToggle={() => {
                pins.toggle(project.id);
                focusAfterRender(`pin:${project.id}`);
              }}
            />
          ) : undefined
        }
      />
    );
  };

  const listed: Array<ReactElement> = [];
  if (drag === null) {
    rows.forEach((project, index) => listed.push(rowOf(project, index)));
  } else {
    resting.forEach((project, index) => {
      if (index === drag.overIndex) {
        listed.push(<Slot key="slot" height={drag.height} />);
      }
      listed.push(rowOf(project, index));
    });
    if (drag.overIndex >= resting.length) {
      listed.push(<Slot key="slot" height={drag.height} />);
    }
  }

  return (
    <section aria-labelledby={headingId} className="mx-2">
      <div className={groupHeading}>
        <span aria-hidden="true" className="flex text-dim">
          <PinGlyph filled size={11} />
        </span>
        <span id={headingId} className={groupTitle}>
          Pinned
        </span>
        {pinCount === 0 ? null : <span className={groupCount}>{pinCount}</span>}
        {editing ? (
          <button
            ref={register('done')}
            type="button"
            onClick={() => {
              pins.setEditing(false);
              focusAfterRender('edit');
            }}
            className={cx(
              textButton,
              'bg-surface-2 text-fg ring-1 ring-line-strong ring-inset hover:bg-hover',
            )}
          >
            Done
          </button>
        ) : null}
        {!editing && pinCount > 0 ? (
          <button
            ref={register('edit')}
            type="button"
            aria-label="Edit pins"
            onClick={() => {
              pins.setEditing(true);
              focusAfterRender('done');
            }}
            className={cx(
              textButton,
              'bg-transparent text-acc hover:bg-surface-2 hover:text-acc-2',
            )}
          >
            Edit
          </button>
        ) : null}
      </div>
      {pins.failure === null ? null : (
        <SaveFailedNotice
          message={pins.failure.message}
          onRetry={pins.retry}
          onDismiss={pins.dismiss}
        />
      )}
      {editing ? (
        <p id={helpId} className="m-0 px-2.5 pb-1.5 text-small leading-[1.45] text-faint">
          Drag ⠿ to reorder, or click it for Move up and down. Saves as you go.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <PinnedEmpty
          pinCount={pinCount}
          noMatchText={noMatchText}
          editing={editing}
          onChoose={() => {
            pins.setEditing(true);
            focusAfterRender('done');
          }}
        />
      ) : (
        <ul
          ref={listRef}
          aria-label="Pinned projects"
          className="m-0 grid list-none content-start gap-0 p-0 pt-0.5 pb-2"
        >
          {listed}
        </ul>
      )}
      {drag !== null && dragged !== undefined
        ? createPortal(
            <ul
              inert
              aria-hidden="true"
              style={{ top: drag.top, left: drag.left, width: drag.width }}
              className="pointer-events-none fixed z-20 m-0 list-none p-0"
            >
              <ProjectRow
                {...rowProps(dragged)}
                editingPins
                lookWhileMoving="lifted"
                leading={<PinGripGhost />}
                trailing={<PinToggleGhost />}
              />
            </ul>,
            document.body,
          )
        : null}
    </section>
  );
};
