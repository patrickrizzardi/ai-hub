---
name: Hub Tool Text Protocol
description: "How to write and grade all text the hub ships to agents: tool descriptions, field texts, group and pattern blocks, the tool map."
---

## Scope

This covers all text the hub ships to agents: tool descriptions, each field's `describe` text, group blocks, pattern blocks and the tool map. The calling agent can't read the hub's source code and may hold none of the owner's Library rules. This text is all it can rely on, so a limit that lives only in code is learned by refusal.

## Terms

- **group block:** text shared by several tools, written once and injected when the agent holds any tool the block is keyed to. A block is keyed by a tool list: a tool category, or a pattern that crosses categories (a *pattern block*, such as owner-approval requests).
- **hub-wide block:** a block shipped to every session that gets hub tools, whatever tools it holds, and keyed to no tool list.
- **map line:** a tool's one-line entry in the tool map. The map lists only the tools the agent holds, grouped by category, in every session that gets hub tools.
- **look-alike:** another tool an agent could plausibly pick for the same job, declared next to the tool in code, beside its map line.
- **batch:** the tools one worker changes in one brief.

## Standards

- **A tool's own text carries what it does, what it changes, every limit its code enforces that a caller can hit, and the tool that does what it can't, even when a Library rule also covers them.** Why: a rule that covers a tool is not a reason to leave the tool unclear.
- **Keep org policy out of tool text:** who merges, review or fixer order, conduct advice the code doesn't enforce. Why: it belongs to the owner's rules and changes without a code change.
- **Assume no Library rule, and name no Library item and no owner's name.** The text must read true for any owner, including one with an empty Library. Why: the hub ships the same text to every owner.
- **Say shared text once, in a block.** Every sentence in a block must apply to every tool it is keyed to; a limit only one tool's code enforces stays in that tool. Why: a block sentence that fits only some tools misleads the others.
- **Point to the hub-wide owner-markdown writing block; never copy it.** Why: a copy costs tokens in every tool and drifts.
- **Define the map line next to the tool in code, and render it only into the map.** It says "use for X", plus "not Y (use Z)" only for a declared look-alike. The map drops "use Z" when the agent doesn't hold Z. The description never repeats it. Why: the map answers which tool; the description answers how to call it.
- **When a tool's allowed or refused behaviour changes, change its text in the same commit.** Why: the text is the agent's only documentation.
- **Write for the agent in plain words, and make every sentence earn its tokens.** Why: every sentence costs tokens in each session that carries the tool.

## Grading checklist

The Adherence Fixer grades each batch of tools against this list after the worker finishes. Every item is pass/fail, judged from the tool's description, field texts, group block and map line; items 15 and 16 also need the code (cite file:line). Report each failure by item number and tool.

**What and when**
1. The first sentence says what the tool does and what it changes, or that it is read-only.
2. If the answer isn't immediate, the text says when and how it arrives.
3. Every refusal the code can give the caller is predictable from the text.
4. Where an agent would plausibly reach for this tool for a job it can't do, the text names the tool that does it.

**Fields**

5. Each id field says which tool gives the id.
6. Each field says what left out, null and empty do, where they differ.
7. No field restates its schema: type, enum values, size or count limits, required, default.

**Trimming**

8. Nothing repeats the tool's group or pattern block, the hub-wide blocks, or the map line. Inside the tool, the description and its fields never repeat each other.
9. No history.
10. No filler or emphasis.
11. Nothing says who holds the tool.
12. Deletion test: removing any one sentence would let a call be refused or go wrong, or let the agent pick the wrong tool.

**Tool vs rule**

13. No org policy.
14. No Library item or owner's name.
15. Every stated limit is enforced by the code.
16. Every code limit a caller can hit is stated.

**Blocks, per batch**

17. Every block sentence applies to every keyed tool.
18. No block holds a limit that only one tool's code enforces.

**Map line**

19. One line, beginning "use for", at most 20 words.
20. "not Y (use Z)" only for a look-alike declared next to the tool in code.
21. The map line is not repeated in the description and doesn't contradict it.

**Batch level:** no sentence appears in two tools outside a block; look-alike pairs agree both ways; no tool's text contradicts another's (for example, one tool saying only the owner writes plans while another lets the plan's leader edit them).
