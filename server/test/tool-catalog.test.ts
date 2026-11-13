import { expect, test } from 'bun:test';
import { toolCatalog } from '../modules/library/toolCatalog';

// Bug caught: two groups of the served catalog share a label (a new category labelled like an
// existing one, as "Planning and notebooks" was for the note tools), so the Tools tab shows two
// groups the owner cannot tell apart. Tier: Low (catalog data), named by card #289.
test('every group label in the served catalog is unique', () => {
  const labels = toolCatalog().groups.map(({ label }) => label);
  const repeated = labels.filter((label, index) => labels.indexOf(label) !== index);
  expect(repeated).toEqual([]);
});
