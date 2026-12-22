import type { Row } from './rows';
import { targetKeyOf } from './reactions';

export const rowHoldingTarget = (rows: ReadonlyArray<Row>, targetKey: string): Row | undefined =>
  rows.find((candidate) => {
    if (candidate.kind !== 'part') {
      return false;
    }
    const { part } = candidate;
    if (part.kind === 'interim' || part.kind === 'final') {
      return part.id !== undefined && targetKeyOf('message', part.id) === targetKey;
    }
    if (part.kind === 'images') {
      return part.images.some((image) => targetKeyOf('image', image.id) === targetKey);
    }
    return (
      part.kind === 'files' && part.files.some((file) => targetKeyOf('file', file.id) === targetKey)
    );
  });
