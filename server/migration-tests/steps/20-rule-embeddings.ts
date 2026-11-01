import { expect } from 'bun:test';
import type { Step } from '../step';
import { vectorColumns } from './22-drop-rule-embeddings';

/*
 * Migration 20 (vector columns on rules). Its own down runs only after migration 22's down has put
 * back what 22 dropped (asserted in 22's step).
 */

const step: Step = {
  // Bug caught: a 22 down that restores the columns in a shape 20's down cannot remove.
  afterDown: async (db) => {
    expect(await vectorColumns(db)).toEqual([]);
  },
};

export default step;
