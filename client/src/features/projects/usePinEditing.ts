import { useEffect, useMemo, useState } from 'react';

import { describeFailure } from '@/lib/failure';

import type { Project } from '../library/api/types';
import { movedTo, pinnedIds } from './pinOrder';
import type { PinMove } from './PinControls';
import { useSavePins } from './useSavePins';

const FLASH_MS = 650;

interface PickedUp {
  readonly id: number;
  readonly ids: ReadonlyArray<number>;
}

interface SaveFailure {
  readonly ids: ReadonlyArray<number>;
  readonly message: string;
}

export interface PinEditing {
  readonly editing: boolean;
  readonly setEditing: (editing: boolean) => void;
  readonly ids: ReadonlyArray<number>;
  readonly pickedId: number | null;
  readonly announcement: string;
  readonly justPinnedId: number | null;
  readonly failure: SaveFailure | null;
  readonly toggle: (id: number) => void;
  readonly move: (id: number, move: PinMove) => void;
  readonly placeAt: (id: number, index: number) => void;
  readonly pickUpOrDrop: (id: number) => void;
  readonly nudge: (id: number, direction: 'up' | 'down') => void;
  readonly cancelPickUp: () => boolean;
  readonly retry: () => void;
  readonly dismiss: () => void;
}

export const usePinEditing = (projects: ReadonlyArray<Project>): PinEditing => {
  const save = useSavePins();
  const savedIds = useMemo(() => pinnedIds(projects), [projects]);
  const [editing, setEditingState] = useState(false);
  const [pickedUp, setPickedUp] = useState<PickedUp | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [justPinnedId, setJustPinnedId] = useState<number | null>(null);
  const [failure, setFailure] = useState<SaveFailure | null>(null);

  useEffect(() => {
    if (justPinnedId === null) {
      return undefined;
    }
    const timer = setTimeout(() => setJustPinnedId(null), FLASH_MS);
    return (): void => clearTimeout(timer);
  }, [justPinnedId]);

  const nameOf = (id: number): string =>
    projects.find((project) => project.id === id)?.name ?? 'The project';

  const commit = (ids: ReadonlyArray<number>): void => {
    setFailure(null);
    save.mutate(ids, {
      onError: (error) => setFailure({ ids, message: describeFailure(error).message }),
    });
  };

  const announcePosition = (id: number, ids: ReadonlyArray<number>): void =>
    setAnnouncement(`${nameOf(id)}, position ${ids.indexOf(id) + 1} of ${ids.length}`);

  const toggle = (id: number): void => {
    if (savedIds.includes(id)) {
      commit(savedIds.filter((pinned) => pinned !== id));
      setAnnouncement(`${nameOf(id)} unpinned`);
      return;
    }
    const next = [...savedIds, id];
    commit(next);
    setJustPinnedId(id);
    setAnnouncement(`${nameOf(id)} pinned, position ${next.length} of ${next.length}`);
  };

  const placeAt = (id: number, index: number): void => {
    const next = movedTo(savedIds, id, index);
    commit(next);
    announcePosition(id, next);
  };

  const move = (id: number, step: PinMove): void => {
    const at = savedIds.indexOf(id);
    if (step === 'unpin') {
      toggle(id);
      return;
    }
    const target = { top: 0, up: at - 1, down: at + 1, bottom: savedIds.length - 1 }[step];
    placeAt(id, target);
  };

  const pickUpOrDrop = (id: number): void => {
    if (pickedUp === null || pickedUp.id !== id) {
      setPickedUp({ id, ids: savedIds });
      setAnnouncement(
        `${nameOf(id)} picked up. Arrow keys move it, Space drops it, Escape cancels.`,
      );
      return;
    }
    const changed = pickedUp.ids.some((pinned, index) => pinned !== savedIds[index]);
    if (changed) {
      commit(pickedUp.ids);
    }
    setPickedUp(null);
    setAnnouncement(`${nameOf(id)} dropped at position ${pickedUp.ids.indexOf(id) + 1}`);
  };

  const nudge = (id: number, direction: 'up' | 'down'): void => {
    if (pickedUp === null || pickedUp.id !== id) {
      return;
    }
    const next = movedTo(
      pickedUp.ids,
      id,
      pickedUp.ids.indexOf(id) + (direction === 'up' ? -1 : 1),
    );
    setPickedUp({ ...pickedUp, ids: next });
    announcePosition(id, next);
  };

  const cancelPickUp = (): boolean => {
    if (pickedUp === null) {
      return false;
    }
    setPickedUp(null);
    setAnnouncement('Move cancelled');
    return true;
  };

  return {
    editing,
    setEditing: (next) => {
      setPickedUp(null);
      setEditingState(next);
    },
    ids: pickedUp?.ids ?? savedIds,
    pickedId: pickedUp?.id ?? null,
    announcement,
    justPinnedId,
    failure,
    toggle,
    move,
    placeAt,
    pickUpOrDrop,
    nudge,
    cancelPickUp,
    retry: () => {
      if (failure !== null) {
        commit(failure.ids);
      }
    },
    dismiss: () => setFailure(null),
  };
};
