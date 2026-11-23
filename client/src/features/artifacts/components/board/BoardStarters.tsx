import type { ReactElement } from 'react';

const STARTER_PROMPTS: ReadonlyArray<string> = [
  'Put the Tidewater home, pricing and sign-up drafts on this board',
  'Make three hero variants for the home page side by side here',
  'Add every tidewater artifact from today, newest on the left',
];

interface BoardStartersProps {
  readonly onPick: (prompt: string) => void;
}

/** An empty board's chat (docs/mockups/artifact-boards.html, "Empty board"): what the agent can do and three prompts to start. */
export const BoardStarters = ({ onPick }: BoardStartersProps): ReactElement => (
  <div className="grid flex-none gap-2.5 border-b border-line p-4 text-ui text-prose">
    <p className="m-0">
      <b className="font-medium text-fg">This board is empty.</b> The agent you chat with can:
    </p>
    <ul className="m-0 grid list-disc gap-1 pl-[18px] text-dim">
      <li>place artifacts that already exist on it,</li>
      <li>make new artifacts straight onto it,</li>
      <li>move, resize and remove frames.</li>
    </ul>
    <p className="m-0">Try one of these:</p>
    <div className="grid gap-1.5">
      {STARTER_PROMPTS.map((prompt) => (
        <button
          key={prompt}
          type="button"
          onClick={() => onPick(prompt)}
          className="cursor-pointer rounded-control border-0 bg-surface px-[11px] py-[9px] text-left text-ui text-fg ring-1 ring-line-solid ring-inset hover:bg-hover hover:ring-acc-edge"
        >
          {prompt}
        </button>
      ))}
    </div>
  </div>
);
