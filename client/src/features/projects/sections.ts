/**
 * A project's sections, the tabs along its header's foot: Overview at the project's own address,
 * Sessions, Plan, Library, Artifacts, Credentials, Toolchains, Git and Editor at /projects/:id/sessions,
 * /plan, /library, /artifacts, /credentials, /toolchains, /git and /editor.
 */
export type ProjectSection =
  | 'overview'
  | 'sessions'
  | 'plan'
  | 'library'
  | 'artifacts'
  | 'credentials'
  | 'toolchains'
  | 'git'
  | 'editor';

const sectionWords: ReadonlyArray<ProjectSection> = [
  'sessions',
  'plan',
  'library',
  'artifacts',
  'credentials',
  'toolchains',
  'git',
  'editor',
];

/** The section an address names; null for a word that is not one. */
export const sectionOf = (word: string | undefined): ProjectSection | null => {
  if (word === undefined) {
    return 'overview';
  }
  return sectionWords.find((section) => section === word) ?? null;
};

/** Where a project's section lives. */
export const sectionPath = (projectId: number, section: ProjectSection): string =>
  section === 'overview' ? `/projects/${projectId}` : `/projects/${projectId}/${section}`;

/** Where a project's Sessions tab opens on one session. */
export const sessionPath = (projectId: number, sessionId: string): string =>
  `${sectionPath(projectId, 'sessions')}?id=${sessionId}`;
