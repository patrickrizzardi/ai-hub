import type OrgGroup from '../../database/models/OrgGroup';
import type OrgLine from '../../database/models/OrgLine';
import type OrgOwnerLine from '../../database/models/OrgOwnerLine';
import type OrgSeat from '../../database/models/OrgSeat';
import type {
  OrgGroupView,
  OrgLineView,
  OrgOwnerLineView,
  OrgSeatView,
} from '../../../shared/validation/Org';

// A chart row as the API answers with it (shared/validation/Org.ts): times as ISO text.

export const seatView = (seat: OrgSeat): OrgSeatView => ({
  id: seat.id,
  agentId: seat.agentId,
  maxRunning: seat.maxRunning,
  x: seat.x,
  y: seat.y,
  groupId: seat.groupId,
  createdAt: seat.createdAt.toISOString(),
  updatedAt: seat.updatedAt.toISOString(),
});

export const lineView = (line: OrgLine): OrgLineView => ({
  id: line.id,
  fromSeatId: line.fromSeatId,
  toSeatId: line.toSeatId,
  kind: line.kind,
  backBrief: line.backBrief,
  closingChecklist: line.closingChecklist,
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

export const ownerLineView = (line: OrgOwnerLine): OrgOwnerLineView => ({
  id: line.id,
  seatId: line.seatId,
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

// projectIds: the projects linked to the group, ascending (groupProjects.ts).
export const groupView = (group: OrgGroup, projectIds: Array<number>): OrgGroupView => ({
  id: group.id,
  name: group.name,
  projectIds,
  createdAt: group.createdAt.toISOString(),
  updatedAt: group.updatedAt.toISOString(),
});
