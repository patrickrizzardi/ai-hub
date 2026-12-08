import { always, eventually, extract, now, weighted } from "@antithesishq/bombadil";
import { actions, isAction } from "@antithesishq/bombadil/actions";
import {
  back,
  clicks,
  forward,
  inputs,
  reload,
  scroll,
} from "@antithesishq/bombadil/browser/defaults/actions";
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

const visible = (element: Element): boolean => {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
};

const barFaces = /(\d+ running|ALL AGENTS (PAUSED|STOPPED)|Pausing…|Resuming…|Stopping)/;

const page = extract((state) => {
  const document = state.document;
  const buttons = Array.from(document.querySelectorAll("button")).filter(visible);
  const buttonShown = (name: string) =>
    buttons.some((button) => button.textContent?.trim() === name);
  const loadingIndicators = Array.from(document.querySelectorAll("[role=status], [aria-busy=true]"))
    .filter(visible)
    .map((element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").trim())
    .filter((label) => /^loading/i.test(label));

  let barText = "";
  const killAll = buttons.find((button) => button.textContent?.trim() === "Kill all");
  for (let ancestor = killAll?.parentElement; ancestor && barText === ""; ancestor = ancestor.parentElement) {
    if (barFaces.test(ancestor.innerText ?? "")) barText = ancestor.innerText;
  }

  return {
    bodyText: (document.body.innerText ?? "").trim(),
    loadingIndicators,
    overflowPixels: document.documentElement.scrollWidth - state.window.innerWidth,
    pauseAllButtonShown: buttonShown("Pause all"),
    resumeAllButtonShown: buttonShown("Resume all"),
    barText,
    unlabelledButtons: buttons
      .filter(
        (button) =>
          (button.textContent ?? "").trim() === "" &&
          (button.closest("label")?.textContent ?? "").trim() === "" &&
          !button.getAttribute("aria-label") &&
          !button.getAttribute("aria-labelledby") &&
          !button.getAttribute("title"),
      )
      .map((button) => button.outerHTML.slice(0, 300)),
  };
});

const signOutClicksRemoved = clicks.filter(
  (action) =>
    !(isAction(action, "Click") && action.Click.fingerprint.textContent === "Sign out"),
);

const blankPage = () => page.current.bodyText === "";

export const waitWhileBlank = actions(() => (blankPage() ? ["Wait"] : []));

export const exploration = weighted([
  [100, signOutClicksRemoved],
  [40, inputs],
  [10, scroll],
  [3, back],
  [1, forward],
  [1, reload],
]);

export const noBlankPage = always(
  now(blankPage).implies(eventually(() => !blankPage()).within(5, "seconds")),
);

const stillLoading = () => page.current.loadingIndicators.length > 0;

export const loadingEventuallyEnds = always(
  now(stillLoading).implies(eventually(() => !stillLoading()).within(10, "seconds")),
);

export const noHorizontalOverflow = always(() => page.current.overflowPixels <= 1);

const bar = () => page.current.barText;
const inAppShell = () => bar() !== "";
const heldFace = () => /ALL AGENTS (PAUSED|STOPPED)/.test(bar());
const runningFace = () => /\d+ running/.test(bar());

const barFaceMatchesItsButtons = () =>
  page.current.resumeAllButtonShown === heldFace() &&
  page.current.pauseAllButtonShown === runningFace();

export const pauseBarButtonsMatchItsFace = always(
  now(() => inAppShell() && !barFaceMatchesItsButtons()).implies(
    eventually(() => !inAppShell() || barFaceMatchesItsButtons()).within(5, "seconds"),
  ),
);

export const heldBarNeverShowsRunning = always(() => !(heldFace() && runningFace()));

export const everyButtonHasAName = always(() => page.current.unlabelledButtons.length === 0);
