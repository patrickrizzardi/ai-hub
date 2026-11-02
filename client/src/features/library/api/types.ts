import type { AgentDetail, AgentListView } from '@shared/validation/Agent';
import type { BulkAgentPreview, BulkAgentRequest } from '@shared/validation/BulkAgent';
import type { BulkItemRolesPreview, BulkItemRolesRequest } from '@shared/validation/BulkItemRoles';
import type { ProjectAttributes } from '@shared/validation/Project';
import type { PromptText } from '@shared/validation/PromptText';
import type { RoleAttributes } from '@shared/validation/Role';
import type { ItemAgent as ItemAgentView } from '@shared/validation/ItemAgents';
import type { RoleDeleteImpact, RoleJoinPreview } from '@shared/validation/RoleImpact';
import type { RowUpdatedMessage } from '@shared/validation/RowUpdated';
import type { RuleView } from '@shared/validation/Rule';
import type { RunbookView } from '@shared/validation/Runbook';
import type { TaskStatus } from '@shared/validation/Board';
import type { ToolCatalog } from '@shared/validation/ToolCatalog';

/**
 * A shared type as it arrives over HTTP or the socket: JSON carries every date as an ISO string,
 * so a `Date` in the contract is a `string` here.
 */
export type Wire<T> = T extends Date
  ? string
  : T extends ReadonlyArray<infer Item>
    ? Array<Wire<Item>>
    : T extends object
      ? { [Key in keyof T]: Wire<T[Key]> }
      : T;

/*
 * The agent's edit access on the task board, in board status order. The backend adds it to the
 * shared agent view; until that lands on main the client states the field here, and the
 * intersection collapses to the shared type once it does.
 */
interface BoardGrants {
  readonly boardGrants: Array<TaskStatus>;
}

export type Agent = Wire<AgentListView> & BoardGrants;
export type AgentDetailView = Wire<AgentDetail> & BoardGrants;
export type AgentPrompt = PromptText;
export type PromptItem = PromptText['items'][number];
export type Rule = Wire<RuleView>;
export type Runbook = Wire<RunbookView>;
export type ItemAgent = ItemAgentView;
export type Role = Wire<RoleAttributes>;
export type Project = Wire<Omit<ProjectAttributes, 'userId'>>;
export type Tools = ToolCatalog;
export type JoinPreview = RoleJoinPreview;
export type DeleteImpact = RoleDeleteImpact;
export type BulkPreview = BulkAgentPreview;
export type BulkRequest = BulkAgentRequest;
export type BulkItemRolesReview = BulkItemRolesPreview;
export type BulkItemRolesBody = BulkItemRolesRequest;
// the pushed agent row is the list row, so it carries the grants too
type RowUpdatedWire = Wire<RowUpdatedMessage>;
export type RowUpdated =
  | Exclude<RowUpdatedWire, { kind: 'agent' }>
  | (Extract<RowUpdatedWire, { kind: 'agent' }> & { readonly row: BoardGrants });

/** A rule or a runbook: the two library items an agent loads, edited in one shared editor. */
export type ItemKind = 'rule' | 'runbook';
