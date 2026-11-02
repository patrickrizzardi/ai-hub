# Planning and execution tools: decisions

Settled decisions for the hub's planning tool, execution tool and recon tool. Hub agents never see
the owner's Claude Code rules, so anything these tools rely on (spikes first, work then right then
fast, parking, blocker test) is carried by the tools themselves, in their questions, refusals and
descriptions.

## Status

Waiting on the research findings (exit questions on what makes plans succeed, drag or creep, and on
how LLM agents fail at planning). Each decision below gets kept, changed or cut against them. The
level-and-style grid and the first slice follow.

## Shape

- **Stateful tools, not runbooks.** A tool asks questions in a fixed order and refuses the next one
  until the current one is answered. The order is the point: sequential thinking, one step at a time.
- **Branching.** Earlier answers (the level, the style, what is unknown) pick the later questions.
- **Sequences are data.** A style is a set of question rows, not code, so a new style is rows.
- **Every answer is a concrete output**: a file list, a dependency, a named risk, a measure. A lazy
  answer is visible and can be refused.
- **Code checks structure, order, references and quotes. Reviewers grade content.** No tool claims
  to judge an architecture.
- **Resumable.** A guided session's state lives in the database, so a plan can span sessions.
- **Timed.** Every step is time-stamped, so a slow plan shows where the time went.
- **Swift is the top priority.** Sequence length scales by level (tactical about five questions,
  operational about twelve, strategic waits on the owner). Anything that is not a foundational
  blocker is parked during planning itself.

## Levels

- **Strategic**: intent, end state, measures, lines of effort. Intent, constraints and success
  measures come from the owner.
- **Operational**: execution and support for one deliverable.
- **Tactical**: tasks and their checklists. Folds into the execution tool.
- **Plans nest.** Each plan has a level and a parent; a child reads its parent's intent first.
- **Child plans are written just in time**, each only after the deliverable before it lands.
- **A routing sequence runs first** and picks the level and style: how many teams, how reversible,
  how much is unknown. Most work lands at operational or tactical.

## Styles (proposed; each designed in depth when it is built)

- **Strategic**: design thinking; scenario planning or pre-mortem for hard-to-undo bets; OKRs as the
  goal format.
- **Operational**: MDMP; Shape Up shaping (fixed appetite, scope cut to fit); Wardley mapping.
- **Research and experiments**: hypothesis, variables, measurement, kill criteria.
- **Marketing**: campaign brief (audience, message, channel, measures).
- **Tactical, inside execution**: troop leading procedures, sprints, spikes.
- **Precision**: its own style on a single plan, checked against reference data with tolerance
  bands. Not a global setting.
- **Guards are split**: engine-level guards apply to every plan; style-level guards to one style.

## The plan record

- **OPORD-shaped, filled in order.** Each question writes one paragraph (situation, mission and
  intent, execution, support, command and signal) as structured fields on the plan row, rendered as
  its markdown body. Paragraph three does not open until two is filled.
- **The first answer creates the plan row** if none exists; later answers fill it.
- **Intent the owner already gave skips approval** when the agent quotes it word for word and the
  tool finds the quote in the owner's messages. Intent the agent writes goes to the owner for
  approval. The record shows quoted or approved.
- **Overlap check before the row exists.** The tool lists the project's open plans; the agent
  declares none, supersedes part of one (the old plan links to the new one), or finishes the old one
  first.
- **Parked review before planning.** The ledger entries for the area are listed; each is marked
  fired, waiting or overtaken. Only fired entries come into scope.
- **Measures.** Every plan states measures of effectiveness (did we hit the goal) and of performance
  (did we do the work). The execution tool's after action review checks them.
- **The board is used by the tool, not by memory**: it fills the plan row and creates the cards and
  their dependencies.

## Spikes

- **Spikes come before the plan that depends on them.** The planning sequence asks what is unknown;
  each answer becomes a spike card with a time box and exit questions, and the plan depends on it.
  The plan cannot go active until its spikes report.
- **Hard time box.** On expiry the work takes the fallback (fake it, author it, or park the question)
  and moves on.
- **Kept spike code is reused.** The spike card's findings carry the tested snippet with its file
  and commit, and the task that builds on it links the spike card.

## Courses of action

- **Strategic and operational only**, scaled by reversibility: a hard-to-undo choice needs at least
  two alternatives with tradeoffs; a reversible one needs one, plus a line on why it is reversible.
- **Execution gets a nudge** at accept to think of a few ways before starting, with nothing written.

## Execution

- **Per task: make it work, make it right, make it fast.** Work reaches green against the contract.
  Right is cleanup for simplicity and repetition, by the same agent in the same task, before handoff.
  Fast happens only on a measured need; without one it is a parked entry with a measured trigger,
  and a parked performance entry never holds up a plan.
- **Up front regardless**: schema, data format, API and index shape, and obvious waste (N+1 queries,
  quadratic work over unbounded input, whole-table reads for a count).
- **Backbrief** reuses the existing delegate-line setting: the worker restates the task, the end
  state and its questions at accept, and the leader corrects it before work starts.
- **The first-line leader is involved only** for a scope question, a deadlock between agents, or
  finished work. Finished work gets a quick spot check, then goes to review; anything missing goes
  back to whoever owns it.
- **Consult lines** can act on what comes up in discussion only inside the exact scope the plan or
  task allows.
- **OODA is the replanning loop** when the ground changes during execution.
- **Military execution is the inspiration**, adapted per style.

## Recon

- **Its own reusable tool**, on the same engine, usable with or without a plan.

## First slice (after the research)

1. **Grid**: one page, one line per level and style naming what is distinctive, to prove the
   foundation holds all of them.
2. **Foundation**: plan rows gain level, parent, supersedes link, style and structured paragraphs,
   plus a table for each guided session's state.
3. **Spike**: the routing sequence and the operational OPORD sequence with its spike step, run on
   one real ai-hub job against today's planning, measuring time and plan quality.
4. **Then**: backbrief at accept, the other styles as rows, the execution tool, recon.
