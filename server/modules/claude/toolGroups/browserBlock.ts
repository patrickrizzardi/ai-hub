import { IDLE_END_MS, MAX_DRIVE_MS } from '../../browserDriver/limits';
import type { ToolBlock } from './toolBlocks';

const minutesOf = (milliseconds: number): number => milliseconds / 60_000;

const WHAT_A_DRIVE_IS = `A drive is one headless browser tab, with a 1280 by 720 window, that the hub runs and records as video; every page it visits is logged by the hub. It reaches only the app in this sandbox, on localhost, 127.0.0.1 or [::1] at the app's own port. A drive ends when browser_end_drive is called, after ${minutesOf(IDLE_END_MS)} minutes without a browser call, ${minutesOf(MAX_DRIVE_MS)} minutes after it began, when the session's run ends or when the browser crashes; the hub then stores the recording as a proof artifact whose id browser_end_drive gives, so there is nothing to stop or save.`;

const OPENS_DRIVE = `It opens the session's drive first when there is none, so no start call is needed; with no page loaded the tab is blank.`;

const ELEMENT = `The element is given by role and name: its accessible role and its exact accessible name, as browser_snapshot shows them. After acting it waits for the page to settle and answers with the page's route. A call is refused, with the number found, when no element or more than one has that role and name.`;

export const browserBlock: ToolBlock = {
  id: 'browserTools',
  version: 1,
  sections: [
    {
      tools: [
        'browser_start_drive',
        'browser_navigate',
        'browser_snapshot',
        'browser_click',
        'browser_type',
        'browser_screenshot',
        'browser_run_script',
        'browser_end_drive',
      ],
      text: WHAT_A_DRIVE_IS,
    },
    {
      tools: [
        'browser_navigate',
        'browser_snapshot',
        'browser_click',
        'browser_type',
        'browser_screenshot',
      ],
      text: OPENS_DRIVE,
    },
    { tools: ['browser_click', 'browser_type'], text: ELEMENT },
  ],
};
