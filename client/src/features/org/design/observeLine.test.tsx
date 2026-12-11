import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { afterEach, expect, test } from 'bun:test';

import { fakeHub, Harness, handleOf } from './designHub.testing';

afterEach(cleanup);

const lineWrites = (
  requests: ReadonlyArray<{ method: string; path: string; body: unknown }>,
): Array<unknown> =>
  requests.filter((r) => r.method === 'POST' && r.path === '/org/lines').map((r) => r.body);

// Bug: an Alt drag from a side handle is saved as a consult line (the kind is read before the
// drop, not at it), a second observe line to the same seat is sent to the server instead of refused
// where it was dropped, the observe line cannot be opened and removed like the other two kinds, or
// the chart summary counts consult lines and says nothing of observe ones.
// Tier: Medium (user flow writing to the chart).
test('an Alt drag from a side handle draws an observe line, a duplicate is refused, and it is removed with Delete', async () => {
  const hub = fakeHub('unused');
  render(<Harness transport={hub.transport} />);
  const altAt = (type: string, x: number, y: number): PointerEvent =>
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      pointerId: 1,
      bubbles: true,
      altKey: true,
    });
  const altDrag = (handle: Element, to: { x: number; y: number }): void => {
    act(() => {
      fireEvent(handle, altAt('pointerdown', 0, 0));
    });
    act(() => {
      window.dispatchEvent(altAt('pointermove', to.x, to.y));
    });
    act(() => {
      window.dispatchEvent(altAt('pointerup', to.x, to.y));
    });
  };

  altDrag(await handleOf('planner', 'right'), { x: 112, y: 428 });
  await waitFor(() =>
    expect(lineWrites(hub.requests)).toEqual([
      { fromSeatId: 1, toSeatId: 2, kind: 'observe', backBrief: false, closingChecklist: true },
    ]),
  );
  await screen.findByRole('heading', { name: 'Observe line' });
  expect(screen.getByRole('status').textContent).toBe('planner now observes executor.');

  altDrag(await handleOf('planner', 'right'), { x: 112, y: 428 });
  expect((await screen.findByRole('alert')).textContent).toContain(
    'planner already has an observe line to executor.',
  );
  expect(lineWrites(hub.requests)).toHaveLength(1);

  fireEvent.click(await screen.findByRole('button', { name: /Watches\s*executor/ }));
  const canvas = screen.getByRole('application');
  canvas.focus();
  const press = { button: 0, pointerId: 2, clientX: 5, clientY: 5 };
  fireEvent.pointerDown(canvas, press);
  fireEvent.pointerUp(canvas, press);
  expect((await screen.findByText(/0 consult lines, 1 observe line/)).textContent).toContain(
    '2 seats',
  );
  const plannerSeat = await screen.findByRole('button', { name: 'planner seat' });
  fireEvent.pointerDown(plannerSeat, press);
  fireEvent.pointerUp(plannerSeat, press);
  fireEvent.click(await screen.findByRole('button', { name: /Watches\s*executor/ }));
  canvas.focus();
  fireEvent.keyDown(canvas, { key: 'Delete' });
  const asked = await screen.findByRole('dialog');
  expect(
    within(asked).getByText('Delete the observe line from planner to executor?'),
  ).toBeDefined();
  fireEvent.click(within(asked).getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(hub.requests.some((r) => r.method === 'DELETE' && r.path === '/org/lines/1')).toBe(true),
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Removed the observe line: planner no longer watches executor.',
    ),
  );
});
