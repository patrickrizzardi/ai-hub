import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { hubTools } from '../../shared/validation/Claude';
import { launchBlocks } from '../modules/claude/platformPrompt';
import { hubToolsToMeasure } from '../modules/claude/tools';
import { agentsBlock } from '../modules/claude/toolGroups/agentsBlock';
import { artifactBlock } from '../modules/claude/toolGroups/artifactBlock';
import { fileBlock } from '../modules/claude/toolGroups/fileBlock';
import { browserBlock } from '../modules/claude/toolGroups/browserBlock';
import { boardBlock } from '../modules/claude/toolGroups/boardBlock';
import { lessonBlock } from '../modules/claude/toolGroups/lessonBlock';
import { ownerDecisionBlock } from '../modules/claude/toolGroups/ownerDecisionBlock';
import { gitBlock } from '../modules/claude/toolGroups/gitBlock';
import { sshBlock } from '../modules/claude/toolGroups/sshBlock';
import { libraryBlock } from '../modules/claude/toolGroups/libraryBlock';
import { noteBlock } from '../modules/claude/toolGroups/noteBlock';
import { planningBlock } from '../modules/claude/toolGroups/planningBlock';
import { OWNER_READS } from '../../shared/ownerText';

const hub = (...names: Array<string>): Array<string> => names.map((name) => `mcp__hub__${name}`);

// Text of the GitHub sections and of the local ones, by a phrase only that section has.
const GITHUB_TEXT = "When it asks GitHub it uses the owner's GitHub token";
const GITHUB_ONLY_TEXT = 'It works only in a project with a GitHub repository';
const BASE_CHOICE_TEXT = 'A branch may have one open pull request per base branch';
const APPROVAL_TEXT = "A call that needs the owner's approval returns at once";
const LOCAL_TEXT = "It works only on this session's own worktree";
const PROJECT_TEXT = "It acts on this session's project's repository";
const SHARED_FOLDER_TEXT = "A session with no worktree works in the project's shared folder";
const SHELL_TEXT = "Your shell's git can only read";
const REF_TEXT = 'ref is a commit sha (7 to 40 hex digits';
const NAME_TEXT =
  'A branch name you give (a tag name too, for git_show and git_read) is refused unless';
const OWN_REPO_TEXT = "It acts on this session's project's GitHub repository";
const NAMED_BRANCH_TEXT = 'With no branch it acts on your own worktree';
const FENCED_TEXT = 'comes back between ⟦id⟧ and ⟦/id⟧ markers';
const SCRUBBED_TEXT = "The owner's secret values are taken out of what you send to GitHub";
const PATHS_TEXT = "A path you give is relative to the repository's top folder";
const CUT_OFF_TEXT = 'An answer past 60,000 characters is cut off';
// Text of the SSH sections, by a phrase only that section has.
const LEVELS_TEXT = 'It is about SSH access';
const SERVER_TEXT = "It runs on one of the owner's own servers";
const STREAMS_TEXT = 'Each stream is cut at 64 KiB';

// Text of the agents block's sections, by a phrase only that section has.
const ATTACHMENTS_TEXT = 'attachmentIds sends images and files of your own session';
const WHOLE_TEXT = 'The receiver never sees your conversation';
const NEW_AGENT_RUN_TEXT = 'The call answers at once with the session id';
const CONTEXT_TEXT = 'the hub asks the session to hand its work off';
const HANDOFF_TEXT = 'A handoff is state, remaining and traps';

// The library sections, by a phrase only that section has.
const FILING_TEXT = 'It changes nothing now; the answer is';
const WAITING_TEXT = 'When the item already has a change waiting';
const CLASH_TEXT = 'A merge clashes when the same field';
const FIELDS_TEXT = 'A field left out keeps the item';
const NEW_ITEM_TEXT = 'A new item is matched by its name';
const ROLES_TEXT = 'An agent gets every rule and runbook that shares a role';
const DECISION_TEXT = 'reaches you later as a hub message';
const REQUEST_CAP_TEXT = 'at most 25 requests waiting for the owner';
const SWITCHES_TEXT = "the owner's switch for its action";
const ONE_AT_A_TIME_TEXT = 'you have one at a time';
const HANDED_OFF_TEXT = 'refused naming the successor';
const RULES_TEXT = 'A global rule or runbook with no role';
const DELETE_TEXT = 'An approved delete is permanent';
const READ_ONLY_TEXT = 'Without an id it lists every one of the owner';
const CHANGES_TEXT = 'It covers only the requests the write and delete tools file';

// Text of each note section, by a phrase only that section has.
const MODEL_TEXT = 'A note belongs to the agent that wrote it';
const VISIBLE_TEXT = 'It works only on notes you can see';
const NO_SUCH_TEXT = 'A note outside that is refused in the same words';
const OWN_ONLY_TEXT = 'A note you did not write is refused';
const CLEANUP_TEXT = 'It is refused in a notes cleanup session';
const WRITING_TEXT = 'Where a note goes is set by these answers';
const COUNTED_TEXT = "Counting a note's tokens";
const CONFIRMS_TEXT = 'counts as confirming';
const SHOWN_TEXT = "It shows each note's id";
// Text of the artifact and file sections, by a phrase only that section has.
const ARTIFACT_KEPT_TEXT = 'never in a project folder';
const FRAME_TEXT = 'sandboxed frame';
const ARTIFACT_GIVEN_TEXT = 'No such artifact';
const SHARE_SOURCE_TEXT = 'tool-results';
const CAPTION_TEXT = 'It takes no caption';
const FORWARD_ROUTE_TEXT = 'It sends only up the chain';

// Text of the planning sections, by a phrase only that section has.
const OWN_SESSION_TEXT = 'names one of your own sessions';
const CLOSED_SESSION_TEXT = 'It is refused once the session is committed or abandoned';
const PLAN_WAITING_TEXT = 'It is refused while the session waits on the owner';
const ASKING_TEXT = 'goes to the chat of your own session first';
const PLAN_LEADER_TEXT = "Only the plan's leader";

const BELOW_SIGHT_TEXT = 'It may be given the sessionId of any agent below the ones you dispatched';
const REPORT_SHAPE_TEXT = "Its answer gives the agent's report";
const REPORT_HUB_NOTE_TEXT = 'followed by a hub note when the agent';
const REACH_TEXT = 'It acts on an agent you dispatched or consulted while your org line';
const ENDED_RUNS_TEXT = 'A run it ends does not report to the agent above it';
const HELD_AGENT_TEXT = 'A held agent takes no new message';
const HELD_BELOW_TEXT = 'Its answer lists the agent and each agent below it that this call held';
const HOLD_ENDS_WAIT_TEXT =
  'ends any wait_for_agents or wait_for_checks that held agent is in at once';

describe('the text hub tools share, sent once per block and only for tools the run holds', () => {
  // Medium tier. Bug caught: the git text sent to an agent with no git or GitHub tool (context
  // spent on tools it cannot call), sent more than once, or a GitHub or approval paragraph sent to
  // an agent that holds only local git tools or only recon, which the paragraph is not true of.
  test.each([
    {
      held: ['Read', 'Bash', ...hub('read_task', 'recon')],
      present: [],
      absent: [GITHUB_TEXT, LOCAL_TEXT],
    },
    {
      held: hub('worktree_status'),
      present: [PROJECT_TEXT, LOCAL_TEXT],
      absent: [GITHUB_TEXT, BASE_CHOICE_TEXT, APPROVAL_TEXT, SHELL_TEXT, SHARED_FOLDER_TEXT],
    },
    {
      held: hub('git_commit'),
      present: [PROJECT_TEXT, LOCAL_TEXT, SHELL_TEXT],
      absent: [GITHUB_TEXT, GITHUB_ONLY_TEXT, BASE_CHOICE_TEXT, APPROVAL_TEXT, REF_TEXT],
    },
    // git_show and git_read need no worktree, so they are not told one is needed
    {
      held: hub('git_show', 'git_read'),
      present: [PROJECT_TEXT, REF_TEXT, NAME_TEXT],
      absent: [LOCAL_TEXT, SHELL_TEXT, GITHUB_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('worktree_create'),
      present: [PROJECT_TEXT, SHARED_FOLDER_TEXT, SHELL_TEXT, NAME_TEXT, GITHUB_TEXT],
      absent: [LOCAL_TEXT, GITHUB_ONLY_TEXT, APPROVAL_TEXT, REF_TEXT],
    },
    // an attach needs no worktree and always waits for the owner, so it gets the approval text only
    {
      held: hub('git_attach_github'),
      present: [APPROVAL_TEXT, SWITCHES_TEXT],
      absent: [PROJECT_TEXT, LOCAL_TEXT, GITHUB_TEXT, SHELL_TEXT],
    },
    {
      held: hub('git_diff'),
      present: [LOCAL_TEXT, GITHUB_TEXT, PATHS_TEXT, CUT_OFF_TEXT],
      absent: [SHELL_TEXT, GITHUB_ONLY_TEXT, APPROVAL_TEXT, REF_TEXT, SHARED_FOLDER_TEXT],
    },
    {
      held: hub('git_merge'),
      present: [LOCAL_TEXT, SHARED_FOLDER_TEXT, SHELL_TEXT, APPROVAL_TEXT],
      absent: [GITHUB_TEXT, GITHUB_ONLY_TEXT, PATHS_TEXT, REF_TEXT],
    },
    {
      held: hub('git_push'),
      present: [LOCAL_TEXT, GITHUB_TEXT, GITHUB_ONLY_TEXT, APPROVAL_TEXT],
      absent: [BASE_CHOICE_TEXT, SHARED_FOLDER_TEXT],
    },
    // pr_read takes a number or acts on the worktree branch's pull request, never a branch name
    {
      held: hub('pr_read'),
      present: [
        GITHUB_TEXT,
        GITHUB_ONLY_TEXT,
        OWN_REPO_TEXT,
        BASE_CHOICE_TEXT,
        FENCED_TEXT,
        CUT_OFF_TEXT,
      ],
      absent: [
        PROJECT_TEXT,
        LOCAL_TEXT,
        SHELL_TEXT,
        APPROVAL_TEXT,
        NAMED_BRANCH_TEXT,
        NAME_TEXT,
        SCRUBBED_TEXT,
      ],
    },
    // pr_merge is refused in a project with no GitHub repository, so it is not told the hub's own
    // repository is an option
    {
      held: hub('pr_merge'),
      present: [OWN_REPO_TEXT, LOCAL_TEXT, SHARED_FOLDER_TEXT, BASE_CHOICE_TEXT, APPROVAL_TEXT],
      absent: [PROJECT_TEXT, NAMED_BRANCH_TEXT, NAME_TEXT, SCRUBBED_TEXT, CUT_OFF_TEXT],
    },
    {
      held: hub('pr_checks'),
      present: [
        NAMED_BRANCH_TEXT,
        NAME_TEXT,
        BASE_CHOICE_TEXT,
        OWN_REPO_TEXT,
        FENCED_TEXT,
        CUT_OFF_TEXT,
      ],
      absent: [LOCAL_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT],
    },
    // the tools whose answer can be long are told of the cut-off, and only those
    {
      held: hub('pr_list'),
      present: [OWN_REPO_TEXT, FENCED_TEXT, CUT_OFF_TEXT],
      absent: [LOCAL_TEXT, NAMED_BRANCH_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('wait_for_checks'),
      present: [NAMED_BRANCH_TEXT, OWN_REPO_TEXT, FENCED_TEXT, CUT_OFF_TEXT],
      absent: [LOCAL_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('ci_logs'),
      present: [NAMED_BRANCH_TEXT, OWN_REPO_TEXT, FENCED_TEXT, CUT_OFF_TEXT],
      absent: [LOCAL_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT],
    },
    {
      held: hub('pr_comment'),
      present: [OWN_REPO_TEXT, BASE_CHOICE_TEXT, SCRUBBED_TEXT, FENCED_TEXT],
      absent: [NAMED_BRANCH_TEXT, NAME_TEXT, APPROVAL_TEXT, CUT_OFF_TEXT],
    },
    {
      held: hub('pr_create'),
      present: [NAME_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT, OWN_REPO_TEXT],
      absent: [NAMED_BRANCH_TEXT, BASE_CHOICE_TEXT, LOCAL_TEXT, CUT_OFF_TEXT],
    },
    // pr_diff reads any pull request by number: paths and the cut-off apply, a branch does not
    {
      held: hub('pr_diff'),
      present: [OWN_REPO_TEXT, PATHS_TEXT, CUT_OFF_TEXT, FENCED_TEXT],
      absent: [LOCAL_TEXT, BASE_CHOICE_TEXT, NAMED_BRANCH_TEXT, NAME_TEXT, SCRUBBED_TEXT],
    },
    {
      held: hub('ci_runs'),
      present: [OWN_REPO_TEXT, NAME_TEXT, FENCED_TEXT],
      absent: [NAMED_BRANCH_TEXT, BASE_CHOICE_TEXT, SCRUBBED_TEXT, APPROVAL_TEXT, CUT_OFF_TEXT],
    },
    {
      held: hub('issue_create'),
      present: [GITHUB_TEXT, APPROVAL_TEXT, SCRUBBED_TEXT, FENCED_TEXT],
      absent: [LOCAL_TEXT, BASE_CHOICE_TEXT, NAME_TEXT, CUT_OFF_TEXT],
    },
    {
      held: hub('issue_read'),
      present: [OWN_REPO_TEXT, FENCED_TEXT, CUT_OFF_TEXT],
      absent: [SCRUBBED_TEXT, APPROVAL_TEXT, BASE_CHOICE_TEXT],
    },
  ])('$held gets the sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'gitTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<git-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the SSH text sent to an agent with no ssh tool, sent more than once,
  // or the server paragraph (refusals, the log, the output cut) sent to an agent that holds only
  // ssh_access_request, which connects to no server and returns no output.
  test.each([
    {
      held: ['Read', 'Bash', ...hub('read_task', 'git_status')],
      present: [],
      absent: [LEVELS_TEXT, SERVER_TEXT, STREAMS_TEXT],
    },
    {
      held: hub('ssh_access_request'),
      present: [LEVELS_TEXT],
      absent: [SERVER_TEXT, STREAMS_TEXT],
    },
    {
      held: hub('ssh_fetch'),
      present: [LEVELS_TEXT, SERVER_TEXT],
      absent: [STREAMS_TEXT],
    },
    {
      held: hub('ssh_probe'),
      present: [LEVELS_TEXT, SERVER_TEXT, STREAMS_TEXT],
      absent: [],
    },
  ])('$held gets the SSH sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'sshTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<ssh-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the agents text sent to an agent with none of its tools (context spent
  // on tools it cannot call), or a paragraph sent to an agent whose tools it is not true of: the
  // hand-off and result-arrival paragraphs to an agent that only asks or answers, or the
  // attachments paragraph to one that only hands off.
  test.each([
    {
      held: ['Read', ...hub('read_task')],
      present: [],
      absent: [ATTACHMENTS_TEXT, HANDOFF_TEXT],
    },
    {
      held: hub('ask_agent'),
      present: [ATTACHMENTS_TEXT, WHOLE_TEXT],
      absent: [NEW_AGENT_RUN_TEXT, CONTEXT_TEXT, HANDED_OFF_TEXT, HANDOFF_TEXT],
    },
    {
      held: hub('answer_agent'),
      present: [ATTACHMENTS_TEXT, WHOLE_TEXT],
      absent: [NEW_AGENT_RUN_TEXT, CONTEXT_TEXT, HANDED_OFF_TEXT, HANDOFF_TEXT],
    },
    {
      held: hub('consult_agent'),
      present: [ATTACHMENTS_TEXT, WHOLE_TEXT, NEW_AGENT_RUN_TEXT],
      absent: [CONTEXT_TEXT, HANDED_OFF_TEXT, HANDOFF_TEXT],
    },
    {
      held: hub('hand_off'),
      present: [CONTEXT_TEXT, HANDED_OFF_TEXT, HANDOFF_TEXT],
      absent: [ATTACHMENTS_TEXT, WHOLE_TEXT, NEW_AGENT_RUN_TEXT],
    },
    {
      held: hub('dispatch_agent'),
      present: [
        ATTACHMENTS_TEXT,
        WHOLE_TEXT,
        NEW_AGENT_RUN_TEXT,
        CONTEXT_TEXT,
        HANDED_OFF_TEXT,
        HANDOFF_TEXT,
      ],
      absent: [],
    },
  ])('$held gets the agents sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'agentTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<agent-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the library text sent to an agent with no library tool, sent more than
  // once, or a paragraph sent to a tool it is not true of (the clash and onPending text to
  // write_org, which has no onPending; the delete text to a write tool; the project-item text to a
  // tool that sets no project).
  test.each([
    { held: ['Read', ...hub('read_task', 'recon')], present: [], absent: [FILING_TEXT] },
    {
      held: hub('write_org'),
      present: [FILING_TEXT, WAITING_TEXT],
      absent: [
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
        DELETE_TEXT,
        CHANGES_TEXT,
      ],
    },
    {
      held: hub('write_project'),
      present: [FILING_TEXT, WAITING_TEXT, CLASH_TEXT],
      absent: [FIELDS_TEXT, NEW_ITEM_TEXT, ROLES_TEXT, RULES_TEXT, DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('write_role'),
      present: [FILING_TEXT, WAITING_TEXT, CLASH_TEXT, NEW_ITEM_TEXT, ROLES_TEXT],
      absent: [FIELDS_TEXT, RULES_TEXT, DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('write_rule'),
      present: [
        FILING_TEXT,
        WAITING_TEXT,
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
      ],
      absent: [DELETE_TEXT, CHANGES_TEXT],
    },
    {
      held: hub('delete_role'),
      present: [FILING_TEXT, DELETE_TEXT],
      absent: [
        WAITING_TEXT,
        CLASH_TEXT,
        FIELDS_TEXT,
        NEW_ITEM_TEXT,
        ROLES_TEXT,
        RULES_TEXT,
        CHANGES_TEXT,
      ],
    },
    {
      held: hub('list_library_changes'),
      present: [CHANGES_TEXT],
      absent: [FILING_TEXT, WAITING_TEXT, DELETE_TEXT, READ_ONLY_TEXT],
    },
    {
      held: hub('read_rule'),
      present: [READ_ONLY_TEXT],
      absent: [FILING_TEXT, WAITING_TEXT, DELETE_TEXT, CHANGES_TEXT],
    },
    { held: hub('read_tools'), present: [], absent: [READ_ONLY_TEXT] },
    { held: hub('mark_lesson_applied', 'record_lesson'), present: [], absent: [READ_ONLY_TEXT] },
  ])('$held gets the library sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'libraryTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<library-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the owner-decision paragraph (Inbox, hub message, 25 waiting) missing
  // for a tool that files a request for the owner, sent to one that files none, or the
  // one-at-a-time replacement sent to the library tools, where a second write merges or revises.
  test.each([
    { held: ['Read', ...hub('read_task', 'git_commit')], present: [], absent: [DECISION_TEXT] },
    { held: hub('ssh_access_request'), present: [DECISION_TEXT, ONE_AT_A_TIME_TEXT], absent: [] },
    { held: hub('toolchain_request'), present: [DECISION_TEXT, ONE_AT_A_TIME_TEXT], absent: [] },
    { held: hub('write_rule'), present: [DECISION_TEXT], absent: [ONE_AT_A_TIME_TEXT] },
    { held: hub('delete_agent'), present: [DECISION_TEXT], absent: [ONE_AT_A_TIME_TEXT] },
    { held: hub('write_org'), present: [DECISION_TEXT], absent: [ONE_AT_A_TIME_TEXT] },
    { held: hub('delete_runbook'), present: [DECISION_TEXT], absent: [ONE_AT_A_TIME_TEXT] },
    { held: hub('list_library_changes'), present: [], absent: [DECISION_TEXT] },
    { held: hub('withdraw_library_change', 'read_rule'), present: [], absent: [DECISION_TEXT] },
    {
      held: hub('git_push', 'pr_create'),
      present: [REQUEST_CAP_TEXT],
      absent: [DECISION_TEXT, ONE_AT_A_TIME_TEXT],
    },
    { held: hub('git_commit', 'pr_read'), present: [], absent: [REQUEST_CAP_TEXT] },
    {
      held: hub(
        'ssh_access_request',
        'toolchain_request',
        'write_agent',
        'delete_role',
        'write_org',
      ),
      present: [DECISION_TEXT, ONE_AT_A_TIME_TEXT],
      absent: [],
    },
  ])('$held gets the owner-decision sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'ownerDecisionTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text.split(sentence)).toHaveLength(2);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<owner-decision-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the note text sent to an agent with no note tool, or a section that is
  // not true of the tools the run holds sent with them (the write limits to a reader, the
  // cleanup-session refusal to read_note, the ownership refusal to a creator).
  test.each([
    {
      held: ['Read', ...hub('git_status')],
      present: [],
      absent: [MODEL_TEXT],
    },
    {
      held: hub('read_note'),
      present: [MODEL_TEXT, VISIBLE_TEXT, NO_SUCH_TEXT, CONFIRMS_TEXT, SHOWN_TEXT],
      absent: [OWN_ONLY_TEXT, CLEANUP_TEXT, WRITING_TEXT, COUNTED_TEXT],
    },
    {
      held: hub('list_notes'),
      present: [MODEL_TEXT, VISIBLE_TEXT, SHOWN_TEXT],
      absent: [NO_SUCH_TEXT, OWN_ONLY_TEXT, CONFIRMS_TEXT],
    },
    {
      held: hub('read_archived_notes'),
      present: [MODEL_TEXT, SHOWN_TEXT],
      absent: [VISIBLE_TEXT, CONFIRMS_TEXT, WRITING_TEXT],
    },
    {
      held: hub('create_note'),
      present: [MODEL_TEXT, CLEANUP_TEXT, WRITING_TEXT, COUNTED_TEXT],
      absent: [VISIBLE_TEXT, OWN_ONLY_TEXT, CONFIRMS_TEXT, SHOWN_TEXT],
    },
    {
      held: hub('delete_note'),
      present: [MODEL_TEXT, VISIBLE_TEXT, OWN_ONLY_TEXT, CLEANUP_TEXT],
      absent: [WRITING_TEXT, COUNTED_TEXT, CONFIRMS_TEXT],
    },
    {
      held: hub('propose_notes_cleanup'),
      present: [MODEL_TEXT, VISIBLE_TEXT, WRITING_TEXT],
      absent: [OWN_ONLY_TEXT, CLEANUP_TEXT, COUNTED_TEXT, SHOWN_TEXT],
    },
  ])('$held gets the note sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'noteTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<note-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the planning text sent to an agent with no planning tool, or a
  // paragraph sent to a tool it is not true of (plan_abandon, which ends a wait that the others are
  // refused on; plan_start, which takes no session; edit_plan, which has no session at all).
  test.each([
    {
      held: hub('read_task', 'move_task'),
      present: [],
      absent: [OWN_SESSION_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_start'),
      present: [],
      absent: [
        OWN_SESSION_TEXT,
        CLOSED_SESSION_TEXT,
        PLAN_WAITING_TEXT,
        ASKING_TEXT,
        PLAN_LEADER_TEXT,
      ],
    },
    {
      held: hub('plan_abandon'),
      present: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT],
      absent: [PLAN_WAITING_TEXT, ASKING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_status'),
      present: [OWN_SESSION_TEXT, ASKING_TEXT],
      absent: [CLOSED_SESSION_TEXT, PLAN_WAITING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('plan_defer'),
      present: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT, PLAN_WAITING_TEXT],
      absent: [ASKING_TEXT, PLAN_LEADER_TEXT],
    },
    {
      held: hub('edit_plan'),
      present: [PLAN_LEADER_TEXT],
      absent: [OWN_SESSION_TEXT, CLOSED_SESSION_TEXT, PLAN_WAITING_TEXT, ASKING_TEXT],
    },
  ])('$held gets the planning sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'planningTools',
    );
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    // plan_start alone still gets the reply sentence, so the block exists whenever a section does
    expect(blocks).toHaveLength(held.length === 2 ? 0 : 1);
    expect(text === '' || text.startsWith('<planning-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the agent-control text sent to an agent that holds none of those
  // tools, or a paragraph sent to a tool it is not true of (the hold paragraphs to kill_agent, the
  // report shape to a hold tool, the below-tree sight to a tool that may not look below).
  test.each([
    {
      held: ['Read', ...hub('read_task')],
      present: [],
      absent: [BELOW_SIGHT_TEXT, REACH_TEXT, HELD_AGENT_TEXT],
    },
    {
      held: hub('agent_status'),
      present: [BELOW_SIGHT_TEXT],
      absent: [
        REPORT_SHAPE_TEXT,
        REACH_TEXT,
        HELD_AGENT_TEXT,
        HOLD_ENDS_WAIT_TEXT,
        HANDED_OFF_TEXT,
        CONTEXT_TEXT,
      ],
    },
    {
      held: hub('wait_for_agents'),
      present: [
        BELOW_SIGHT_TEXT,
        REPORT_SHAPE_TEXT,
        REPORT_HUB_NOTE_TEXT,
        HOLD_ENDS_WAIT_TEXT,
        HANDED_OFF_TEXT,
      ],
      absent: [CONTEXT_TEXT, REACH_TEXT, ENDED_RUNS_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT],
    },
    {
      held: hub('kill_agent'),
      present: [REACH_TEXT, REPORT_SHAPE_TEXT, REPORT_HUB_NOTE_TEXT, ENDED_RUNS_TEXT],
      absent: [
        CONTEXT_TEXT,
        BELOW_SIGHT_TEXT,
        HELD_AGENT_TEXT,
        HELD_BELOW_TEXT,
        HOLD_ENDS_WAIT_TEXT,
        HANDED_OFF_TEXT,
      ],
    },
    {
      held: hub('stop_agent'),
      present: [REACH_TEXT, ENDED_RUNS_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT, HOLD_ENDS_WAIT_TEXT],
      absent: [BELOW_SIGHT_TEXT, REPORT_SHAPE_TEXT, HANDED_OFF_TEXT, CONTEXT_TEXT],
    },
    {
      held: hub('pause_agent'),
      present: [REACH_TEXT, HELD_AGENT_TEXT, HELD_BELOW_TEXT, HOLD_ENDS_WAIT_TEXT],
      absent: [ENDED_RUNS_TEXT, REPORT_SHAPE_TEXT, BELOW_SIGHT_TEXT, HANDED_OFF_TEXT, CONTEXT_TEXT],
    },
    {
      held: hub('resume_agent'),
      present: [REACH_TEXT, HELD_AGENT_TEXT],
      absent: [
        HELD_BELOW_TEXT,
        ENDED_RUNS_TEXT,
        REPORT_SHAPE_TEXT,
        HOLD_ENDS_WAIT_TEXT,
        HANDED_OFF_TEXT,
        CONTEXT_TEXT,
      ],
    },
  ])('$held gets the agent-control sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'agentTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<agent-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: a tool's own text and the shared block both carrying a moved
  // sentence (the same words paid for twice), or the owner-markdown paragraph left in a tool or
  // field description after the system prompt's writing block gave it to every agent.
  test('no tool or field description repeats text a block says', () => {
    const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
    const moved = [
      LOCAL_TEXT,
      PROJECT_TEXT,
      SHARED_FOLDER_TEXT,
      SHELL_TEXT,
      REF_TEXT,
      NAME_TEXT,
      OWN_REPO_TEXT,
      NAMED_BRANCH_TEXT,
      FENCED_TEXT,
      SCRUBBED_TEXT,
      PATHS_TEXT,
      CUT_OFF_TEXT,
      GITHUB_TEXT,
      GITHUB_ONLY_TEXT,
      BASE_CHOICE_TEXT,
      APPROVAL_TEXT,
      LEVELS_TEXT,
      SERVER_TEXT,
      STREAMS_TEXT,
      FRAME_TEXT,
      ARTIFACT_GIVEN_TEXT,
      ARTIFACT_KEPT_TEXT,
      SHARE_SOURCE_TEXT,
      CAPTION_TEXT,
      FORWARD_ROUTE_TEXT,
      'no tool takes a repository or address',
      OWN_SESSION_TEXT,
      'no planning session made has no leader',
      ASKING_TEXT,
      'Plan session <id> not found',
      'Plan <id> not found',
      'Text that came from GitHub or a commit',
      ATTACHMENTS_TEXT,
      WHOLE_TEXT,
      NEW_AGENT_RUN_TEXT,
      CONTEXT_TEXT,
      HANDOFF_TEXT,
      'An id from any other source',
      MODEL_TEXT,
      VISIBLE_TEXT,
      NO_SUCH_TEXT,
      OWN_ONLY_TEXT,
      CLEANUP_TEXT,
      WRITING_TEXT,
      COUNTED_TEXT,
      SHOWN_TEXT,
      BELOW_SIGHT_TEXT,
      REPORT_SHAPE_TEXT,
      REACH_TEXT,
      ENDED_RUNS_TEXT,
      HELD_AGENT_TEXT,
      HELD_BELOW_TEXT,
      HOLD_ENDS_WAIT_TEXT,
      'Write for the owner, who reads it rendered as markdown',
      'Markdown the owner reads rendered (no underline',
      FILING_TEXT,
      DECISION_TEXT,
      ONE_AT_A_TIME_TEXT,
      READ_ONLY_TEXT,
      WAITING_TEXT,
      CLASH_TEXT,
      FIELDS_TEXT,
      NEW_ITEM_TEXT,
      ROLES_TEXT,
      RULES_TEXT,
      DELETE_TEXT,
      CHANGES_TEXT,
    ];
    const texts = tools.flatMap(({ name, description, inputSchema }) => [
      [name, description] as const,
      [
        name,
        JSON.stringify(
          z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
            target: 'draft-7',
            io: 'input',
          }),
        ),
      ] as const,
    ]);
    const repeats = texts.flatMap(([name, text]) =>
      moved.filter((sentence) => text.includes(sentence)).map((sentence) => `${name}: ${sentence}`),
    );
    expect(repeats).toEqual([]);
    // the owner-markdown pointer sits in the field that takes the text, not again in its tool's
    // description
    expect(tools.filter(({ description }) => description.includes(OWNER_READS))).toEqual([]);
  });

  // Medium tier. Bug caught: a section naming a tool that was renamed or never existed, so the
  // sentence it moved out of that tool's description reaches no agent and nothing fails.
  test('every tool a section names is a real hub tool', () => {
    const unmatched = [
      ...gitBlock.sections,
      ...sshBlock.sections,
      ...agentsBlock.sections,
      ...libraryBlock.sections,
      ...noteBlock.sections,
      ...artifactBlock.sections,
      ...fileBlock.sections,
      ...boardBlock.sections,
      ...planningBlock.sections,
      ...lessonBlock.sections,
      ...ownerDecisionBlock.sections,
    ].flatMap(({ tools }) =>
      tools.filter(
        (pattern) =>
          !hubTools.some((name) =>
            pattern.endsWith('*')
              ? name.startsWith(`mcp__hub__${pattern.slice(0, -1)}`)
              : name === `mcp__hub__${pattern}`,
          ),
      ),
    );
    expect(unmatched).toEqual([]);
  });
});

describe('the artifact and file blocks, keyed to the tools each sentence is true of', () => {
  // Medium tier. Bug caught: the artifact text sent to an agent with no artifact tool, the frame
  // paragraph (create and update only) sent for a read-only run, or the "given by id or link"
  // paragraph (update and read only) sent for create, which takes no artifact.
  test.each([
    {
      held: ['Read', ...hub('read_task', 'git_status')],
      block: 'artifactTools',
      present: [],
      absent: [ARTIFACT_KEPT_TEXT, FRAME_TEXT, ARTIFACT_GIVEN_TEXT],
    },
    {
      held: hub('artifact_create'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, FRAME_TEXT],
      absent: [ARTIFACT_GIVEN_TEXT],
    },
    {
      held: hub('artifact_update'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, FRAME_TEXT, ARTIFACT_GIVEN_TEXT],
      absent: [],
    },
    {
      held: hub('artifact_read'),
      block: 'artifactTools',
      present: [ARTIFACT_KEPT_TEXT, ARTIFACT_GIVEN_TEXT],
      absent: [FRAME_TEXT],
    },
  ])('$held gets the $block sections it holds a tool of', ({ held, block, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === block,
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<artifact-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: the file text sent to an agent with no file tool, the where-to-save
  // paragraph (share tools only) sent for a forward-only run, or the forwarding route (forward
  // tools only) sent for a share-only run.
  test.each([
    {
      held: ['Read', ...hub('read_task')],
      present: [],
      absent: [SHARE_SOURCE_TEXT, CAPTION_TEXT, FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('share_image'),
      present: [CAPTION_TEXT, SHARE_SOURCE_TEXT],
      absent: [FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('share_file'),
      present: [CAPTION_TEXT, SHARE_SOURCE_TEXT],
      absent: [FORWARD_ROUTE_TEXT],
    },
    {
      held: hub('forward_file'),
      present: [CAPTION_TEXT, FORWARD_ROUTE_TEXT],
      absent: [SHARE_SOURCE_TEXT],
    },
    {
      held: hub('forward_image'),
      present: [CAPTION_TEXT, FORWARD_ROUTE_TEXT],
      absent: [SHARE_SOURCE_TEXT],
    },
  ])('$held gets the fileTools sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'fileTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<file-tools>\n')).toBe(true);
  });
});

// Text of the board sections, by a phrase only that section has.
const SIGHT_TEXT = 'You can see the cards assigned to you';
const ADMIN_EDITS_TEXT = 'A board admin edits any card';
const ADMIN_MOVES_TEXT = 'A board admin has no more power to move or accept';
const NOT_FOUND_TEXT = 'A card you cannot see answers "Card not found"';
const HELD_PLAN_TEXT = "A plan that awaits the owner's approval";
const STEPS_TEXT = 'is refused while a step is unticked';
const GATE_TEXT = 'below the dependency gate';
const VERIFIERS_TEXT = 'starts one verifier session per matching verifier';

describe('the board tools share their text once, sent only for the tools a run holds', () => {
  // Medium tier. Bug caught: the board text sent to an agent with no board tool, a section sent for
  // a tool it is not true of (the verifier paragraph to a run that can only read the board, the
  // steps paragraph to a run that only watches), or sent twice.
  test.each([
    { held: ['Read', ...hub('git_status')], present: [], absent: [SIGHT_TEXT] },
    {
      held: hub('read_board'),
      present: [SIGHT_TEXT, HELD_PLAN_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('watch'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('accept_task'),
      present: [SIGHT_TEXT, ADMIN_MOVES_TEXT, NOT_FOUND_TEXT, HELD_PLAN_TEXT, GATE_TEXT],
      absent: [ADMIN_EDITS_TEXT, STEPS_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('update_task'),
      present: [SIGHT_TEXT, ADMIN_EDITS_TEXT, NOT_FOUND_TEXT, HELD_PLAN_TEXT, STEPS_TEXT],
      absent: [ADMIN_MOVES_TEXT, GATE_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('create_task'),
      present: [SIGHT_TEXT, ADMIN_EDITS_TEXT, HELD_PLAN_TEXT],
      absent: [ADMIN_MOVES_TEXT, NOT_FOUND_TEXT, STEPS_TEXT, GATE_TEXT, VERIFIERS_TEXT],
    },
    {
      held: hub('read_task'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('report_understanding'),
      present: [SIGHT_TEXT, NOT_FOUND_TEXT],
      absent: [
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
    },
    {
      held: hub('submit_verdict'),
      present: [VERIFIERS_TEXT],
      absent: [
        SIGHT_TEXT,
        ADMIN_EDITS_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
      ],
    },
    {
      held: hub('move_task'),
      present: [
        SIGHT_TEXT,
        ADMIN_MOVES_TEXT,
        NOT_FOUND_TEXT,
        HELD_PLAN_TEXT,
        STEPS_TEXT,
        GATE_TEXT,
        VERIFIERS_TEXT,
      ],
      absent: [ADMIN_EDITS_TEXT],
    },
  ])('$held gets the sections it holds a tool of', ({ held, present, absent }) => {
    const blocks = launchBlocks({ toolchains: null, tools: held }).filter(
      (part) => part.source === 'hub' && part.id === 'boardTools',
    );
    expect(blocks).toHaveLength(present.length === 0 ? 0 : 1);
    const text = blocks[0]?.text ?? '';
    for (const sentence of present) expect(text).toContain(sentence);
    for (const sentence of absent) expect(text).not.toContain(sentence);
    expect(text === '' || text.startsWith('<board-tools>\n')).toBe(true);
  });

  // Medium tier. Bug caught: a board tool's own text and the shared block both carrying a moved
  // sentence (the same words paid for twice).
  test('no board tool or field description repeats text the block says', () => {
    const { tools } = hubToolsToMeasure([...hubTools], { toolTimeoutMs: 600_000, waitMs: 597_000 });
    const moved = [
      SIGHT_TEXT,
      ADMIN_EDITS_TEXT,
      ADMIN_MOVES_TEXT,
      NOT_FOUND_TEXT,
      HELD_PLAN_TEXT,
      STEPS_TEXT,
      GATE_TEXT,
      VERIFIERS_TEXT,
      'Card not found',
      'board admin',
      "awaits the owner's approval",
    ];
    const boardNames = new Set(
      boardBlock.sections
        .flatMap(({ tools: names }) => names)
        .filter((name) => !name.endsWith('*')),
    );
    const repeats = tools
      .filter(({ name }) => boardNames.has(name))
      .flatMap(({ name, description, inputSchema }) => {
        const schema = JSON.stringify(
          z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
            target: 'draft-7',
            io: 'input',
          }),
        );
        return moved
          .filter((sentence) => description.includes(sentence) || schema.includes(sentence))
          .map((sentence) => `${name}: ${sentence}`);
      });
    expect(repeats).toEqual([]);
  });
});

const DRIVE_TEXT = 'A drive is one headless browser tab';
const OPENS_DRIVE_TEXT = "It opens the session's drive first when there is none";
const ELEMENT_TEXT = 'The element is given by role and name';

describe('the browser tools share their text once, sent only for the tools a run holds', () => {
  // Medium tier. Bug caught: the element-by-name paragraph sent to a run that can only start or end
  // a drive, or the opens-a-drive paragraph sent for browser_start_drive and browser_end_drive,
  // whose own text says the opposite (end never opens a drive).
  test.each([
    { held: hub('git_status'), present: [], absent: [DRIVE_TEXT] },
    {
      held: hub('browser_start_drive'),
      present: [DRIVE_TEXT],
      absent: [OPENS_DRIVE_TEXT, ELEMENT_TEXT],
    },
    {
      held: hub('browser_end_drive'),
      present: [DRIVE_TEXT],
      absent: [OPENS_DRIVE_TEXT, ELEMENT_TEXT],
    },
    {
      held: hub('browser_snapshot'),
      present: [DRIVE_TEXT, OPENS_DRIVE_TEXT],
      absent: [ELEMENT_TEXT],
    },
    {
      held: hub('browser_click'),
      present: [DRIVE_TEXT, OPENS_DRIVE_TEXT, ELEMENT_TEXT],
      absent: [],
    },
  ])('holding $held', ({ held, present, absent }) => {
    const body = launchBlocks({ toolchains: null, tools: held })
      .filter((part) => part.source === 'hub' && part.id === browserBlock.id)
      .map((part) => part.text)
      .join('\n');
    for (const text of present) expect(body).toContain(text);
    for (const text of absent) expect(body).not.toContain(text);
  });
});
