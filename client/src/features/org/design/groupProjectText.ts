/** The agents in a group, as far as its projects are concerned. */
export interface GroupMember {
  readonly id: number;
  readonly name: string;
  /** The projects attached to the agent by hand: the ones it keeps when the group's link goes. */
  readonly directProjectIds: ReadonlyArray<number>;
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "A", "A and B", "A, B and C". */
const named = (names: ReadonlyArray<string>): string =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;

/** The members that keep `projectId` when the group's link to it goes: they hold it directly too. */
export const keepers = (
  members: ReadonlyArray<GroupMember>,
  projectId: number,
): ReadonlyArray<GroupMember> =>
  members.filter((member) => member.directProjectIds.includes(projectId));

/** What the Unlink button's tooltip says before it is pressed: who loses the project and who keeps it. */
export const unlinkTip = (
  projectName: string,
  groupName: string,
  members: ReadonlyArray<GroupMember>,
  projectId: number,
): string => {
  const keeping = keepers(members, projectId);
  const lead = `Unlink ${projectName}.`;
  if (members.length === 0) {
    return `${lead} No agent is in ${groupName} yet, so none loses it.`;
  }
  const losing = `The ${plural(members.length, 'agent')} in ${groupName} ${members.length === 1 ? 'loses' : 'lose'} it`;
  if (keeping.length === 0) {
    return `${lead} ${losing}.`;
  }
  return `${lead} ${losing}, except ${named(keeping.map((member) => member.name))}, which ${keeping.length === 1 ? 'is' : 'are'} attached to it directly.`;
};

/**
 * What the notice says after an unlink went through: how many agents lost the project (the answer
 * names the agents whose projects changed) and who kept it by a direct link.
 */
export const unlinkedText = (
  groupName: string,
  members: ReadonlyArray<GroupMember>,
  projectId: number,
  lostCount: number,
): string => {
  const keeping = keepers(members, projectId);
  if (members.length === 0) {
    return `No agent was in ${groupName}, so none lost it.`;
  }
  const lost = lostCount === 0 ? 'No agent lost it' : `${plural(lostCount, 'agent')} lost it`;
  if (keeping.length === 0) {
    return `${lost}.`;
  }
  return `${lost}; ${named(keeping.map((member) => member.name))} ${keeping.length === 1 ? 'keeps' : 'keep'} it, attached directly.`;
};
