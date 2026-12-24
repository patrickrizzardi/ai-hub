export type DeliveryAnswer =
  | { status: 200; handled: false; note: string }
  | { status: 202; handled: true }
  | { status: 401; error: string };

export const handled = (): DeliveryAnswer => ({ status: 202, handled: true });

export const ignored = (note: string): DeliveryAnswer => ({ status: 200, handled: false, note });
