export const SETUP_PHASES = [
  'services_start',
  'database_create',
  'database_migrate',
  'server_start',
  'seed',
] as const;

export type SetupPhase = (typeof SETUP_PHASES)[number];

const MARKED_PHASES = SETUP_PHASES.filter((phase) => phase !== 'services_start');

const PHASE_MARKER = 'HUB_PROOF_PHASE';

export type MarkerReading =
  { kind: 'none' } | { kind: 'phase'; phase: SetupPhase } | { kind: 'invalid'; given: string };

const MARKER_AT_START = new RegExp(`^\\s*${PHASE_MARKER}=(\\S*)(?:\\s|$)`);

const isMarkedPhase = (word: string): word is SetupPhase =>
  (MARKED_PHASES as ReadonlyArray<string>).includes(word);

export const readMarker = (command: string): MarkerReading => {
  const match = MARKER_AT_START.exec(command);
  if (match === null) return { kind: 'none' };
  const given = match[1] ?? '';
  return isMarkedPhase(given) ? { kind: 'phase', phase: given } : { kind: 'invalid', given };
};

export const invalidMarkerReason = (given: string): string =>
  `${PHASE_MARKER}=${given} is not a proof setup phase. Use one of: ${MARKED_PHASES.join(', ')}.`;
