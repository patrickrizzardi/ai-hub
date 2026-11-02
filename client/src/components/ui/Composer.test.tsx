import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Composer } from './Composer';

afterEach(cleanup);

const Harness = ({ sent }: { readonly sent: Array<string> }): ReactElement => {
  const [value, setValue] = useState('');
  return (
    <Composer
      label="Message conductor"
      value={value}
      onValueChange={setValue}
      onSend={() => {
        sent.push(value);
        setValue('');
      }}
    />
  );
};

// Bug: Enter sends a half-written message. Tier: Medium (the one box every session writes through).
test('Enter adds a new line and only Ctrl+Enter or Cmd+Enter sends, and never an empty message', async () => {
  const user = userEvent.setup({ delay: null });
  const sent: Array<string> = [];
  render(<Harness sent={sent} />);
  const box = screen.getByRole('textbox', { name: 'Message conductor' });

  await user.click(box);
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(sent).toEqual([]);

  await user.keyboard('first line{Enter}second line');
  expect(sent).toEqual([]);
  expect((box as HTMLTextAreaElement).value).toBe('first line\nsecond line');

  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(sent).toEqual(['first line\nsecond line']);
  expect((box as HTMLTextAreaElement).value).toBe('');

  await user.keyboard('again{Meta>}{Enter}{/Meta}');
  expect(sent).toEqual(['first line\nsecond line', 'again']);
});
