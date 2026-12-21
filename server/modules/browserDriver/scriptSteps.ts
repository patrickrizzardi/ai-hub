import type { DriveRole } from './roles';

export type StepTarget = { role: DriveRole; name: string } | { label: string } | { text: string };

export type ScriptStep =
  | { do: 'go'; url: string }
  | { do: 'click'; target: StepTarget }
  | { do: 'type'; target: StepTarget; text: string; submit?: boolean | undefined }
  | { do: 'select'; target: StepTarget; option: string }
  | { do: 'press'; key: string }
  | { do: 'expect'; target: StepTarget };

export const describeTarget = (target: StepTarget): string => {
  if ('role' in target) return `${target.role} named "${target.name}"`;
  if ('label' in target) return `field labelled "${target.label}"`;
  return `element with the text "${target.text}"`;
};

export const describeStep = (step: ScriptStep): string => {
  if (step.do === 'go') return `go ${step.url}`;
  if (step.do === 'click') return `click ${describeTarget(step.target)}`;
  if (step.do === 'type') return `type "${step.text}" into ${describeTarget(step.target)}`;
  if (step.do === 'select') return `select "${step.option}" in ${describeTarget(step.target)}`;
  if (step.do === 'press') return `press ${step.key}`;
  return `expect ${describeTarget(step.target)} to be visible`;
};
