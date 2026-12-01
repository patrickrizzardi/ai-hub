import * as v from 'valibot';
import { RuleInputSchema, triggerBy } from '../../../shared/validation/Rule';
import type { RuleInput } from '../../../shared/validation/Rule';
import { normalizeMarkdown } from '../../../shared/utils/libraryText';
import type { RuleFormatter } from './repoFormat';

/*
 * A project rule as a file of the project's repository, `.claude/rules/<name>.md`: the pure part of
 * the rules sync (sync.ts). The hub writes the file and reads files it or a person wrote; nobody has
 * to write the format by hand.
 *
 *   ---
 *   name: <rule name>
 *   description: <description>
 *   paths:               # a GLOB rule: one entry per glob; an ALWAYS or RELEVANCE rule has none
 *     - src/**\/*.ts
 *   trigger: relevance   # a RELEVANCE rule only; an ALWAYS or GLOB rule has none
 *   ---
 *
 *   <content>
 *
 * Reading a file is forgiving where Claude Code's own rule files are (no frontmatter at all is a
 * rule), and strict where the hub's library is: what is read goes through RuleInputSchema, so a
 * stored rule is always one the library would have saved. Everything is compared in one canonical
 * form, canon(text) = render(parse(text)): a file with no frontmatter and the file the hub would
 * write for the same rule are equal, so reading a person's file and writing the hub's version of it
 * never looks like a change. A project's Prettier may reflow the file, so the canonical form is the
 * file as that Prettier leaves it. Unknown frontmatter fields are ignored (and dropped by the next write).
 */

// The rule fields a file carries; what RuleInputSchema makes of them (normalized).
export type RuleFileFields = Pick<RuleInput, 'name' | 'description' | 'content' | 'trigger'>;

export type ParsedRuleFile = { ok: true; fields: RuleFileFields } | { ok: false; reason: string };

export const RULES_FOLDER = '.claude/rules';

// A file the sync reads: a markdown file in the rules folder or any folder of it.
export const isRulePath = (path: string): boolean =>
  path.startsWith(`${RULES_FOLDER}/`) && path.endsWith('.md') && !path.includes('//');

const DESCRIPTION_MAX = 255;
const OPENING = /^---[ \t]*\n/;
const CLOSING = /\n---[ \t]*(?:\n|$)/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

interface Split {
  frontmatter: string | null;
  body: string;
}

const split = (text: string): Split => {
  const clean = text.replace(/^﻿/, '').replaceAll(/\r\n?/g, '\n');
  if (!OPENING.test(clean)) return { frontmatter: null, body: clean };
  const afterOpening = clean.replace(OPENING, '');
  // an empty frontmatter has its closing line right after the opening one
  if (/^---[ \t]*(?:\n|$)/.test(afterOpening)) {
    return { frontmatter: '', body: afterOpening.replace(/^---[ \t]*\n?/, '') };
  }
  const closing = CLOSING.exec(afterOpening);
  // an opening line with no closing one is a thematic break of the text, not a frontmatter
  if (closing === null) return { frontmatter: null, body: clean };
  return {
    frontmatter: afterOpening.slice(0, closing.index),
    body: afterOpening.slice(closing.index + closing[0].length),
  };
};

// The text of the first heading outside a code fence, else the first line with text.
const descriptionFrom = (body: string): string => {
  let fence: string | null = null;
  let firstLine: string | null = null;
  for (const line of body.split('\n')) {
    const marker = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (
        marker !== undefined &&
        marker.startsWith(fence.charAt(0)) &&
        marker.length >= fence.length
      ) {
        fence = null;
      }
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      firstLine ??= line.trim();
      continue;
    }
    const heading = HEADING.exec(line)?.[1];
    if (heading !== undefined) return heading.trim().slice(0, DESCRIPTION_MAX).trim();
    if (firstLine === null && line.trim() !== '') firstLine = line.trim();
  }
  return (firstLine ?? '').slice(0, DESCRIPTION_MAX).trim();
};

const stemOf = (path: string): string => {
  const file = path.slice(path.lastIndexOf('/') + 1);
  return file.endsWith('.md') ? file.slice(0, -'.md'.length) : file;
};

const textField = (value: unknown, label: string): string | null | { refusal: string } => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return { refusal: `the frontmatter field ${label} is not text` };
};

const triggerOf = (
  mapping: Record<string, unknown>,
): RuleFileFields['trigger'] | { refusal: string } => {
  const { paths, trigger } = mapping;
  const globs = typeof paths === 'string' ? [paths] : paths;
  if (globs !== undefined && globs !== null) {
    if (!Array.isArray(globs) || globs.some((glob) => typeof glob !== 'string')) {
      return { refusal: 'the frontmatter field paths is not a list of text' };
    }
    const listed = (globs as Array<string>).filter((glob) => glob.trim() !== '');
    if (listed.length > 0) return { by: triggerBy.GLOB, globs: listed.map((glob) => glob.trim()) };
  }
  if (typeof trigger === 'string' && trigger.trim().toLowerCase() === 'relevance') {
    return { by: triggerBy.RELEVANCE };
  }
  return { by: triggerBy.ALWAYS };
};

// A wrapper, so a document with a `refusal` key is not taken for a refusal.
const parseYaml = (text: string): { document: unknown } | { refusal: string } => {
  try {
    return { document: Bun.YAML.parse(text) };
  } catch (error) {
    const why = error instanceof Error ? error.message : 'unreadable';
    return { refusal: `the frontmatter is not valid YAML (${why})` };
  }
};

const mappingOf = (frontmatter: string): Record<string, unknown> | { refusal: string } => {
  if (frontmatter.trim() === '') return {};
  const result = parseYaml(frontmatter);
  if ('refusal' in result) return result;
  const parsed = result.document;
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { refusal: 'the frontmatter is not a mapping of fields' };
  }
  return parsed as Record<string, unknown>;
};

const isRefusal = (value: unknown): value is { refusal: string } =>
  typeof value === 'object' && value !== null && 'refusal' in value;

// The rule fields as a file states them, before the library's rules judge them.
export interface RuleFileCandidate {
  // whether the file opens with a frontmatter block at all
  hasFrontmatter: boolean;
  name: string;
  description: string;
  content: string;
  trigger: RuleFileFields['trigger'];
}

export type ReadCandidate =
  { ok: true; candidate: RuleFileCandidate } | { ok: false; reason: string };

/*
 * What a rule file says, with the frontmatter's name and description (the file's stem and the first
 * heading's text, cut to the description limit, when it has none) and no judgement of them yet. Fails
 * only for a frontmatter the format cannot read: invalid YAML, a field that is not text. O(n) time
 * and memory in the file's size.
 */
export const readRuleFileCandidate = (text: string, path: string): ReadCandidate => {
  const { frontmatter, body } = split(text);
  const mapping = mappingOf(frontmatter ?? '');
  if (isRefusal(mapping)) return { ok: false, reason: mapping.refusal };
  const name = textField(mapping['name'], 'name');
  const description = textField(mapping['description'], 'description');
  if (isRefusal(name)) return { ok: false, reason: name.refusal };
  if (isRefusal(description)) return { ok: false, reason: description.refusal };
  const trigger = triggerOf(mapping);
  if ('refusal' in trigger) return { ok: false, reason: trigger.refusal };
  const content = normalizeMarkdown(body);
  return {
    ok: true,
    candidate: {
      hasFrontmatter: frontmatter !== null,
      name: name ?? stemOf(path),
      description: description ?? descriptionFrom(content),
      content,
      trigger,
    },
  };
};

// One thing the library's rules refuse in a rule's fields: the field's name and the reason.
export interface RuleFieldIssue {
  field: string;
  message: string;
}

export type CheckedFields =
  { ok: true; fields: RuleFileFields } | { ok: false; issues: Array<RuleFieldIssue> };

// Runs the library's rule schema (what a saved rule goes through) over a candidate's fields.
export const checkRuleFields = (
  candidate: Pick<RuleFileCandidate, 'name' | 'description' | 'content' | 'trigger'>,
): CheckedFields => {
  const checked = v.safeParse(RuleInputSchema, {
    name: candidate.name,
    description: candidate.description,
    content: candidate.content,
    trigger: candidate.trigger,
  });
  if (!checked.success) {
    return {
      ok: false,
      issues: checked.issues.map((issue) => ({
        field: issue.path?.map((step) => String(step.key)).join('.') ?? 'rule',
        message: issue.message,
      })),
    };
  }
  const { name, description, content, trigger } = checked.output;
  return { ok: true, fields: { name, description, content, trigger } };
};

/*
 * Reads a rule file. `path` names the file (its stem is the rule's name when the frontmatter has
 * none). A missing description is the first heading's text, else the first line with text, cut to
 * the description limit. Answers the fields as the library stores them, or why it cannot.
 * O(n) time and memory in the file's size.
 */
export const parseRuleFile = (text: string, path: string): ParsedRuleFile => {
  const read = readRuleFileCandidate(text, path);
  if (!read.ok) return read;
  const checked = checkRuleFields(read.candidate);
  if (!checked.ok) {
    return {
      ok: false,
      reason: checked.issues.map((issue) => `${issue.field}: ${issue.message}`).join('; '),
    };
  }
  return { ok: true, fields: checked.fields };
};

/*
 * The file with its name and/or description replaced and nothing else changed: the body is kept as
 * written, the other frontmatter fields keep their values and order, and a field the frontmatter
 * lacks (or a file with no frontmatter at all) gets it at the top. A rename therefore changes only
 * `name:`, and the file keeps its path. Fails for a frontmatter the format cannot read. The
 * frontmatter is written again by the YAML writer, so its comments and quoting style are not kept.
 * O(n) time and memory in the file's size.
 */
export const rewriteRuleFields = (
  text: string,
  patch: { name?: string | undefined; description?: string | undefined },
): { ok: true; text: string } | { ok: false; reason: string } => {
  const { frontmatter, body } = split(text);
  const mapping = mappingOf(frontmatter ?? '');
  if (isRefusal(mapping)) return { ok: false, reason: mapping.refusal };
  const changes = Object.entries(patch).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  const replaced = new Map(changes);
  const kept = Object.entries(mapping).map(([key, value]): [string, unknown] => [
    key,
    replaced.get(key) ?? value,
  ]);
  const added = changes.filter(([key]) => !(key in mapping));
  const yaml = String(
    Bun.YAML.stringify(Object.fromEntries([...added, ...kept]), null, 2),
  ).trimEnd();
  // a file with no frontmatter gets a blank line between the new block and its text
  const gap = frontmatter === null ? '\n' : '';
  return { ok: true, text: `---\n${yaml}\n---\n${gap}${body}` };
};

/*
 * The file the hub writes for a rule: frontmatter (name, description, paths for a GLOB rule,
 * trigger for a RELEVANCE one, in that order) and the content. Always ends with one newline.
 */
export const renderRuleFile = (fields: RuleFileFields): string => {
  const frontmatter: Record<string, unknown> = {
    name: fields.name,
    description: fields.description,
    ...(fields.trigger.by === triggerBy.GLOB ? { paths: fields.trigger.globs } : {}),
    ...(fields.trigger.by === triggerBy.RELEVANCE ? { trigger: 'relevance' } : {}),
  };
  const yaml = String(Bun.YAML.stringify(frontmatter, null, 2)).trimEnd();
  return `---\n${yaml}\n---\n\n${fields.content}\n`;
};

/*
 * The canonical form every comparison of the sync uses: the file the hub would write for what the
 * text says, formatted as the project's Prettier leaves it (repoFormat.ts), so a file the project's
 * formatter reflowed (quotes, list markers, a table's padding) is the same file as the one the hub
 * wrote. Idempotent as long as Prettier is: canon of a canonical text is itself.
 */
export const canonRuleFile = async (
  text: string,
  path: string,
  format: RuleFormatter,
): Promise<{ ok: true; text: string; fields: RuleFileFields } | { ok: false; reason: string }> => {
  const parsed = parseRuleFile(text, path);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    text: await format(renderRuleFile(parsed.fields), path),
    fields: parsed.fields,
  };
};

/*
 * The name a rule's file gets when it is first written: lowercase letters, digits and dashes of its
 * name (any other run of characters one dash), `-2`, `-3` and so on after another path that is
 * taken, compared ignoring case so a case-insensitive checkout cannot hold two.
 */
export const freeRulePath = (name: string, taken: ReadonlySet<string>): string => {
  const lowered = new Set([...taken].map((path) => path.toLowerCase()));
  const slug =
    name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '')
      .slice(0, 80)
      .replaceAll(/-+$/g, '') || 'rule';
  let path = `${RULES_FOLDER}/${slug}.md`;
  for (let attempt = 2; lowered.has(path.toLowerCase()); attempt += 1) {
    path = `${RULES_FOLDER}/${slug}-${attempt}.md`;
  }
  return path;
};
