import { LESSONS_PER_PLAN } from '../../../../shared/validation/Lesson';
import type { ToolBlock } from './toolBlocks';

const LESSON_LIFECYCLE = `A lesson is stored as pending, or as parked when its plan already has ${LESSONS_PER_PLAN} lessons. A lead of its writer approves or archives a pending or parked one (review_lesson). The owner sends an approved lesson to an agent, which marks it applied (mark_lesson_applied) once its change is made. No lesson tool edits or deletes a lesson or undoes a move.`;
const AAR_LEADER = `The hub sends the plan's leader, the agent whose planning session made the plan, the pack and questions once, when the plan's last card is done or cancelled. Only that leader, or an agent leading it (its delegate lines reach it), may call it; anyone else is refused, and so is a plan no planning session made.`;
const WHERE_A_CHANGE_GOES = `A change to how agents are set up or work (a planning question, rule, runbook, agent definition, an agent's tools, a check) is a lesson: record_lesson, or your report to your dispatcher when the work has no plan. A change to the hub's own code is a suggest_hub_change. A one-off slip is neither: put it on a card (create_task) or in your report.`;

export const libraryReadBlock: ToolBlock = {
  id: 'libraryReadTools',
  version: 1,
  sections: [
    {
      tools: ['read_agent', 'read_role', 'read_rule', 'read_runbook'],
      text: `Read-only. Without an id it lists every one of the owner's with its id; with an id it shows that one whole, and an id that is not one of the owner's is refused. A change or a removal is proposed with the write_ or delete_ tool of the same kind.`,
    },
    {
      tools: ['record_lesson', 'review_lesson', 'mark_lesson_applied'],
      text: LESSON_LIFECYCLE,
    },
    {
      tools: ['read_aar_pack', 'submit_aar'],
      text: AAR_LEADER,
    },
    {
      tools: ['record_lesson', 'suggest_hub_change', 'submit_aar'],
      text: WHERE_A_CHANGE_GOES,
    },
  ],
};
