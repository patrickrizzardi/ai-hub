import { expect, test } from 'bun:test';
import { OWNER_PROPERTIES } from '../../../shared/ownerText';
import { AGENT_TAG, composeSystemPrompt } from './platformPrompt';

// Medium tier. Bug caught: the hub's writing instruction missing from an ordinary agent's system
// prompt (dropped from the hub's blocks, or sent outside its tag), or its stored part lacking the
// tag and version that name the exact text sent, so an agent writes for the owner as one mashed
// paragraph.
test('every agent turn is sent the writing-for-the-owner block, ahead of the definition, recorded with its tag and version', () => {
  const { text, parts } = composeSystemPrompt('You are Helper.', []);
  const block = parts.find((part) => part.source === 'hub' && part.id === 'writingForTheOwner');
  expect(block).toMatchObject({ source: 'hub', id: 'writingForTheOwner', version: 1 });
  expect(block?.text.startsWith('<writing-for-the-owner>\n')).toBe(true);
  expect(block?.text.endsWith('\n</writing-for-the-owner>')).toBe(true);
  for (const [name] of OWNER_PROPERTIES) expect(block?.text).toContain(name);
  expect(text).toContain(block?.text ?? 'missing');
  expect(text.indexOf('<writing-for-the-owner>')).toBeLessThan(text.indexOf(`<${AGENT_TAG}>`));
});

// Medium tier. Bug caught: a fresh agent asked to set up code reviewers or fixers builds a dispatch
// chain of its own instead of telling the user the hub runs verification from the verifier list,
// because the verification block is missing from the system prompt, sent outside its tag, or has
// lost the list, the lens or the stop-and-redirect instruction.
test('every agent turn is sent the verification block, ahead of the definition, recorded with its tag and version', () => {
  const { text, parts } = composeSystemPrompt('You are Helper.', []);
  const block = parts.find((part) => part.source === 'hub' && part.id === 'verification');
  expect(block).toMatchObject({ source: 'hub', id: 'verification', version: 1 });
  expect(block?.text.startsWith('<verification>\n')).toBe(true);
  expect(block?.text.endsWith('\n</verification>')).toBe(true);
  for (const phrase of ['verifier list', 'verifier lens', 'done criteria', 'stop and tell them'])
    expect(block?.text).toContain(phrase);
  expect(text).toContain(block?.text ?? 'missing');
  expect(text.indexOf('<verification>')).toBeLessThan(text.indexOf(`<${AGENT_TAG}>`));
});
