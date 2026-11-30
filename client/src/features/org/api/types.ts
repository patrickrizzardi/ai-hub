import type {
  OrgChartView,
  OrgGroupAssign,
  OrgGroupInput,
  OrgGroupView,
  OrgLineInput,
  OrgLinePatch,
  OrgLineView,
  OrgOwnerLineInput,
  OrgOwnerLineView,
  OrgSeatInput,
  OrgSeatPatch,
  OrgSeatView,
} from '@shared/validation/Org';

/* The org chart as it arrives over HTTP: times are already ISO text in the contract. */
export type OrgChart = OrgChartView;
export type OrgSeat = OrgSeatView;
export type OrgLine = OrgLineView;
export type OrgOwnerLine = OrgOwnerLineView;
export type NewSeat = OrgSeatInput;
export type SeatPatch = OrgSeatPatch;
export type NewLine = OrgLineInput;
export type LinePatch = OrgLinePatch;
export type NewOwnerLine = OrgOwnerLineInput;
export type OrgGroup = OrgGroupView;
export type NewGroup = OrgGroupInput;
export type GroupAssignment = OrgGroupAssign;
