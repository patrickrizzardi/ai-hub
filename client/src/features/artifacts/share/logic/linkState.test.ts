import { describe, expect, it } from 'bun:test';

import type { ArtifactShare } from '../api';
import { sharesToPublish } from './linkState';

const shareWith = (changedMarks: Array<number>, missingMarks: Array<number> = []): ArtifactShare =>
  ({
    id: 'share-1',
    access: 'email',
    marks: 'write',
    status: 'active',
    lastPublishError: null,
    link: { predatesMarks: false, missingMarks, changedMarks },
  }) as unknown as ArtifactShare;

describe('High: a link counts as behind after an owner edit', () => {
  it('lists a share whose marks were edited or deleted since it was published, though none is missing', () => {
    expect(sharesToPublish([shareWith([3])])).toHaveLength(1);
    expect(sharesToPublish([shareWith([], [4])])).toHaveLength(1);
    expect(sharesToPublish([shareWith([])])).toHaveLength(0);
  });
});
