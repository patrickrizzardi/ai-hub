/*
 * A worktree's lane in the Editor's mixing desk (docs/design/ui-standards.md "Editor"): a two-letter
 * monogram and a lane colour, the same on the client's strips and chat dock and in VS Code's own
 * badges and status bar (the hub writes them into the presence file, EditorPresence.ts), so "which
 * worktree" is always read as text and never as colour alone. One copy: the client and the server
 * both import this.
 */

/** The agents' lane colours, in the order they are handed out; yours is always `you`. */
export const AGENT_LANE_TONES = ['blue', 'violet', 'orange', 'teal', 'rose', 'gold'] as const;

export type LaneTone = 'you' | (typeof AGENT_LANE_TONES)[number];

/**
 * Each tone's colour. The client's stylesheet holds the same values as `--color-lane-*`
 * (client/src/styles/index.css); laneColours.test.ts fails when the two drift apart.
 */
export const LANE_COLOURS: Readonly<Record<LaneTone, string>> = {
  you: '#d5dbe1',
  blue: '#5b8def',
  violet: '#a77cf0',
  orange: '#e8743b',
  teal: '#2fb7a8',
  rose: '#ec7fb0',
  gold: '#c9b458',
};

export interface Lane {
  readonly monogram: string;
  readonly tone: LaneTone;
}

/** What a lane is worked out from: the worktree's id, whose it is, and its agent's name. */
export interface LaneSubject {
  readonly id: number;
  /** The owner's own worktree, rather than an agent's. */
  readonly mine: boolean;
  /** The agent's name; null for the owner's or when the session or agent is unknown. */
  readonly who: string | null;
}

const words = (name: string): Array<string> => name.split(/[\s_-]+/).filter((word) => word !== '');

/**
 * The monogram's candidates for an agent's name, best first: the first two words' initials
 * ("Test Fixer" → TF), the first and last words' initials, the name's first two letters, then
 * the first letter with the last word's second. A name with no letters reads AG.
 */
export const monogramCandidates = (name: string | null): ReadonlyArray<string> => {
  const parts = words(name ?? '');
  const [first] = parts;
  if (first === undefined) {
    return ['AG'];
  }
  const last = parts.at(-1) ?? first;
  const candidates = [
    `${first.charAt(0)}${parts[1]?.charAt(0) ?? first.charAt(1)}`,
    `${first.charAt(0)}${last.charAt(0)}`,
    first.slice(0, 2),
    `${first.charAt(0)}${last.charAt(1)}`,
  ];
  const usable = candidates
    .filter((candidate) => candidate.length === 2)
    .map((candidate) => candidate.toUpperCase());
  return usable.length === 0 ? ['AG'] : usable;
};

/**
 * The lane of every worktree of the project, by worktree id. The owner's is YOU in its own colour.
 * An agent's colour is the next of the six by worktree id order (wrapping when there are more
 * than six), so it holds while the set of worktrees does; its monogram is the first candidate no
 * earlier worktree took, or the first when all are taken. O(n log n) time, O(n) memory.
 */
export const assignLanes = (subjects: ReadonlyArray<LaneSubject>): ReadonlyMap<number, Lane> => {
  const lanes = new Map<number, Lane>();
  const taken = new Set<string>(['YOU']);
  const byId = [...subjects].sort((a, b) => a.id - b.id);
  let agentIndex = 0;
  for (const subject of byId) {
    if (subject.mine) {
      lanes.set(subject.id, { monogram: 'YOU', tone: 'you' });
      continue;
    }
    const candidates = monogramCandidates(subject.who);
    const monogram = candidates.find((candidate) => !taken.has(candidate)) ?? candidates[0] ?? 'AG';
    taken.add(monogram);
    const tone = AGENT_LANE_TONES[agentIndex % AGENT_LANE_TONES.length] ?? 'blue';
    agentIndex += 1;
    lanes.set(subject.id, { monogram, tone });
  }
  return lanes;
};
