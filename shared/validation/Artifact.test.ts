import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ArtifactMarkInputSchema } from './Artifact';

describe('ArtifactMarkInputSchema', () => {
  const markInput = {
    version: 1,
    frameId: '6f1c3a52-0b0e-4f1e-8d5e-0c6f2f0f1a11',
    shape: { type: 'pin', points: [{ x: 1, y: 2 }] },
  };

  test('requires a frame id that is a uuid', () => {
    expect(v.safeParse(ArtifactMarkInputSchema, markInput).success).toBe(true);
    expect(v.safeParse(ArtifactMarkInputSchema, { ...markInput, frameId: undefined }).success).toBe(
      false,
    );
    expect(v.safeParse(ArtifactMarkInputSchema, { ...markInput, frameId: 'abc' }).success).toBe(
      false,
    );
  });
});
