import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import type { SessionTreeEntry } from '../api/types';
import type { Atom } from './atom';
import type { ToolCall } from './tools';
import { dispatchTool, isOpen, questionTool } from './tools';

const cardCall = (childId: string): ToolCall => ({
  id: `card-${childId}`,
  name: dispatchTool,
  label: '',
  startedAt: null,
  result: { ok: true, output: '', durationMs: 0, childSessionId: childId },
  over: false,
});

export const placeCards = (atoms: Array<Atom>, children: ReadonlyArray<SessionTreeEntry>): void => {
  const carded = new Set(
    atoms.flatMap((atom) =>
      atom.body.kind === 'tool' && atom.body.call.result?.childSessionId !== undefined
        ? [atom.body.call.result.childSessionId]
        : [],
    ),
  );
  for (const child of children) {
    if (carded.has(child.id)) {
      continue;
    }
    const created = Date.parse(child.createdAt);
    let after = -1;
    atoms.forEach((atom, position) => {
      if (atom.index !== undefined && atom.ms !== null && atom.ms <= created) {
        after = position;
      }
    });
    const fallback = atoms.some((atom) => atom.index !== undefined) ? 1 : atoms.length;
    let at = after === -1 ? fallback : after + 1;
    while (atoms[at]?.key.startsWith('card-') === true && at > 0) {
      at += 1;
    }
    atoms.splice(at, 0, {
      key: `card-${child.id}`,
      ms: null,
      body: { kind: 'tool', call: cardCall(child.id) },
    });
  }
};

export const linkQuestions = (
  atoms: Array<Atom>,
  questions: ReadonlyArray<SessionQuestionView>,
  active: boolean,
): Set<string> => {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const named = new Set(
    atoms.flatMap((atom) =>
      atom.body.kind === 'tool' &&
      atom.body.call.name === questionTool &&
      byId.has(atom.body.call.result?.questionId ?? '')
        ? [atom.body.call.result?.questionId ?? '']
        : [],
    ),
  );
  const unnamed = questions.some((question) => !named.has(question.id));
  const placed = new Set<string>();
  for (let at = atoms.length - 1; at >= 0; at -= 1) {
    const atom = atoms[at];
    if (atom?.body.kind !== 'tool' || atom.body.call.name !== questionTool) {
      continue;
    }
    const { call } = atom.body;
    const question = byId.get(call.result?.questionId ?? '');
    if (question !== undefined && !placed.has(question.id)) {
      placed.add(question.id);
      atoms[at] = { ...atom, body: { kind: 'question', question } };
    } else if (unnamed && isOpen(call, active)) {
      atoms.splice(at, 1);
    }
  }
  return placed;
};

export const placeQuestions = (
  atoms: Array<Atom>,
  questions: ReadonlyArray<SessionQuestionView>,
  placed: ReadonlySet<string>,
): void => {
  for (const question of questions) {
    if (placed.has(question.id)) {
      continue;
    }
    const atom: Atom = {
      key: `question-${question.id}`,
      ms: null,
      body: { kind: 'question', question },
    };
    if (question.state === 'open') {
      atoms.push(atom);
      continue;
    }
    const asked = Date.parse(question.createdAt);
    let after = -1;
    atoms.forEach((held, position) => {
      if (held.ms !== null && held.ms <= asked) {
        after = position;
      }
    });
    atoms.splice(after + 1, 0, atom);
  }
};

/**
 * A question tool call that came back with words for you (discussFirst) asked nothing: the words
 * are the agent's reply, so they take the call's place as an ordinary text block.
 */
export const placeDiscussFirst = (atoms: Array<Atom>): void => {
  atoms.forEach((atom, at) => {
    if (atom.body.kind !== 'tool') {
      return;
    }
    const words = atom.body.call.result?.discussFirst;
    if (words === undefined) {
      return;
    }
    atoms[at] = {
      key: atom.key,
      ms: atom.ms,
      ...(atom.index === undefined ? {} : { index: atom.index }),
      body: { kind: 'say', text: words, cut: null },
    };
  });
};
