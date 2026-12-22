export interface StepperStepInput {
  title: string;
  body: string;
  nextOpen?: boolean | undefined;
  question?:
    | { text: string; options: Array<{ label: string; goTo?: string | undefined }> }
    | null
    | undefined;
}

export interface StepperChangesInput {
  title?: string | undefined;
  body?: string | undefined;
  nextOpen?: boolean | undefined;
  question?:
    | { text: string; options: Array<{ label: string; goTo?: string | undefined }> }
    | null
    | undefined;
}

export const stepperActions = ['start', 'add', 'edit', 'remove', 'show', 'end', 'read'] as const;
export type StepperAction = (typeof stepperActions)[number];

export interface StepperInput {
  action: StepperAction;
  title?: string | undefined;
  steps?: Array<StepperStepInput> | undefined;
  after?: string | undefined;
  key?: string | undefined;
  changes?: StepperChangesInput | undefined;
  reason?: string | undefined;
}

export interface StepperOutcome {
  walkthroughId: string;
  text: string;
}

export interface StepperOps {
  stepper: (input: StepperInput) => Promise<StepperOutcome>;
}
