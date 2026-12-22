export type NoticeAction =
  | { label: string; copyText: string }
  | { label: string; run: () => void }
  | { label: string; href: string };

export interface NoticeSpec {
  tone: 'crit' | 'warn';
  icon: 'warn' | 'x';
  lead: string;
  text: string;
  action: NoticeAction | null;
}
