import type { LessonView } from '@shared/validation/Lesson';
import type { OrgChartView } from '@shared/validation/Org';
import type { SessionView } from '@shared/validation/Session';

import { targetWord } from '../../inbox/logic/lessons';
import type { Agent } from '../../library/api/types';

/*
 * What the Send to panel decides (docs/mockups/lessons-page.html, the design notes' "Send to
 * panel"): the message a lesson is sent with, the agents at the top of the org chart, and the
 * sessions it can go to.
 */

/** The message a lesson is sent with, before the owner edits it: a fixed opening, then the lesson. */
export const lessonMessage = (lesson: LessonView, plan: string): string =>
  [
    `Lesson approved from the after action review of ${plan}. Review it, then make the change or propose changes. When done, report back with evidence that the end state holds. Do not mark the lesson applied; the owner does.`,
    '',
    `Lesson: ${lesson.class}`,
    `Cause: ${lesson.cause}`,
    `Applies when: ${lesson.appliesWhen}`,
    `Change (${targetWord(lesson.changeTargetKind)}): ${lesson.changeTarget}`,
    `Done when: ${lesson.endState}`,
    ...(lesson.cost === null ? [] : [`Cost: ${lesson.cost}`]),
    `From plan: ${plan}`,
  ].join('\n');

/**
 * The agents at the top of the org chart: each seat no delegate line leads into (level 1,
 * shared/utils/orgChart.ts), consult lines and owner lines not counting. The seat with the owner's
 * line comes first, then the rest by name. A seat whose agent the library no longer lists is left
 * out.
 */
export const topAgents = (
  chart: OrgChartView | undefined,
  agents: ReadonlyArray<Agent> | undefined,
): Array<Agent> => {
  if (chart === undefined || agents === undefined) {
    return [];
  }
  const led = new Set(
    chart.lines.filter((line) => line.kind === 'delegate').map((line) => line.toSeatId),
  );
  const owned = new Set(chart.ownerLines.map((line) => line.seatId));
  return chart.seats
    .filter((seat) => !led.has(seat.id))
    .flatMap((seat) => {
      const agent = agents.find((one) => one.id === seat.agentId);
      return agent === undefined ? [] : [{ agent, owned: owned.has(seat.id) }];
    })
    .sort((a, b) => Number(b.owned) - Number(a.owned) || a.agent.name.localeCompare(b.agent.name))
    .map(({ agent }) => agent);
};

/** When a session last did anything: its run, else its last update (as the Sessions list sorts). */
const recency = (session: SessionView): number =>
  Date.parse(session.lastRunAt ?? session.updatedAt);

/** How many of the owner's sessions the panel offers. */
export const RECENT_SESSIONS = 5;

/**
 * The owner's most recent sessions, newest first: the ones they started (one they handed over
 * included, as the Sessions list keeps it), none set aside.
 */
export const recentSessions = (
  sessions: ReadonlyArray<SessionView> | undefined,
): Array<SessionView> =>
  (sessions ?? [])
    .filter(
      (session) =>
        (session.parentSessionId === null || session.handedTo !== null) && !session.retired,
    )
    .sort((a, b) => recency(b) - recency(a))
    .slice(0, RECENT_SESSIONS);
