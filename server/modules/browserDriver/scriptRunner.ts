import type { Locator, Page } from 'playwright-core';
import { checkDriveUrl } from './driveUrl';
import type { HostEntry } from './hostEntry';
import { ACTION_TIMEOUT_MS, SCRIPT_EXPECT_TIMEOUT_MS, SCRIPT_TYPING_DELAY_MS } from './limits';
import { routeOfPage, snapshotOfPage } from './pageState';
import { messageOf } from './result';
import { describeStep, describeTarget } from './scriptSteps';
import type { ScriptStep, StepTarget } from './scriptSteps';
import { settlePage } from './settle';

export interface ScriptFailure {
  step: number;
  stepText: string;
  reason: string;
  route: string;
  snapshot: string;
  screenshot: Uint8Array | null;
}

export type ScriptOutcome = { ok: true; steps: number } | { ok: false; failure: ScriptFailure };

export interface ScriptOptions {
  dwellMs: number;
  allowedHosts: ReadonlyArray<HostEntry>;
  onFirstPageRendered: () => Promise<void>;
  glideTo: (target: Locator) => Promise<void>;
}

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const locate = (page: Page, target: StepTarget): Locator => {
  if ('role' in target) return page.getByRole(target.role, { name: target.name, exact: true });
  if ('label' in target) return page.getByLabel(target.label, { exact: true });
  return page.getByText(target.text, { exact: true });
};

const firstLine = (text: string): string => text.split('\n')[0] ?? text;

const reasonOf = (error: unknown, step: ScriptStep): string => {
  if (error instanceof Error && error.name === 'TimeoutError') {
    const waited = step.do === 'expect' ? SCRIPT_EXPECT_TIMEOUT_MS : ACTION_TIMEOUT_MS;
    return `Timed out after ${waited / 1000} s: ${firstLine(error.message)}`;
  }
  return firstLine(messageOf(error));
};

class StepFailed extends Error {}

const visibleTarget = async (
  page: Page,
  target: StepTarget,
  timeout: number,
  unique: boolean,
): Promise<Locator> => {
  const found = locate(page, target);
  await found.first().waitFor({ state: 'visible', timeout });
  if (unique) {
    const count = await found.count();
    if (count > 1) {
      throw new StepFailed(
        `${count} elements are the ${describeTarget(target)}; it must be unique`,
      );
    }
  }
  return found;
};

const performStep = async (
  page: Page,
  step: ScriptStep,
  options: Pick<ScriptOptions, 'glideTo' | 'allowedHosts'>,
): Promise<void> => {
  const { glideTo, allowedHosts } = options;
  if (step.do === 'go') {
    const checked = checkDriveUrl(step.url, allowedHosts);
    if (!checked.ok) throw new StepFailed(checked.message);
    await page.goto(checked.value, { waitUntil: 'load' });
  } else if (step.do === 'click') {
    const button = await visibleTarget(page, step.target, ACTION_TIMEOUT_MS, true);
    await glideTo(button);
    await button.click();
  } else if (step.do === 'type') {
    const field = await visibleTarget(page, step.target, ACTION_TIMEOUT_MS, true);
    await glideTo(field);
    await field.click();
    await field.fill('');
    await field.pressSequentially(step.text, { delay: SCRIPT_TYPING_DELAY_MS });
    if (step.submit === true) await field.press('Enter');
  } else if (step.do === 'select') {
    const field = await visibleTarget(page, step.target, ACTION_TIMEOUT_MS, true);
    await glideTo(field);
    await field.selectOption({ label: step.option });
  } else if (step.do === 'press') {
    await page.keyboard.press(step.key);
  } else {
    await visibleTarget(page, step.target, SCRIPT_EXPECT_TIMEOUT_MS, false);
  }
};

const captureFailure = async (
  page: Page,
  failed: { step: number; scriptStep: ScriptStep; reason: string },
): Promise<ScriptFailure> => {
  const snapshot = await snapshotOfPage(page).catch(
    (error: unknown) => `The page could not be read: ${messageOf(error)}`,
  );
  const screenshot = await page
    .screenshot({ type: 'png' })
    .then((data) => new Uint8Array(data))
    .catch(() => null);
  return {
    step: failed.step,
    stepText: describeStep(failed.scriptStep),
    reason: failed.reason,
    route: routeOfPage(page),
    snapshot,
    screenshot,
  };
};

export const runSteps = async (
  page: Page,
  steps: ReadonlyArray<ScriptStep>,
  options: ScriptOptions,
): Promise<ScriptOutcome> => {
  for (const [index, step] of steps.entries()) {
    try {
      await performStep(page, step, options);
      if (step.do !== 'expect') await settlePage(page);
      if (index === 0) await options.onFirstPageRendered();
      await sleep(options.dwellMs);
    } catch (error) {
      const failure = await captureFailure(page, {
        step: index + 1,
        scriptStep: step,
        reason: reasonOf(error, step),
      });
      return { ok: false, failure };
    }
  }
  return { ok: true, steps: steps.length };
};
