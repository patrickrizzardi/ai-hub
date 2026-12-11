const MINUTE_MS = 60_000;
const WINDOW_MINUTES = 60;

export class RollingCounter {
  private readonly minutesByKey = new Map<string, Map<number, number>>();

  add(key: string, amount: number, nowMs: number): void {
    const minute = Math.floor(nowMs / MINUTE_MS);
    const minutes = this.minutesByKey.get(key) ?? new Map<number, number>();
    minutes.set(minute, (minutes.get(minute) ?? 0) + amount);
    this.minutesByKey.set(key, minutes);
    this.prune(minutes, minute);
  }

  sum(key: string, nowMs: number, windowMinutes: number = WINDOW_MINUTES): number {
    const minutes = this.minutesByKey.get(key);
    if (minutes === undefined) return 0;
    const newest = Math.floor(nowMs / MINUTE_MS);
    let total = 0;
    for (const [minute, amount] of minutes) {
      if (minute > newest - windowMinutes) total += amount;
    }
    return Math.max(0, total);
  }

  keys(): Array<string> {
    return [...this.minutesByKey.keys()];
  }

  private prune(minutes: Map<number, number>, newest: number): void {
    for (const minute of minutes.keys()) {
      if (minute <= newest - WINDOW_MINUTES) minutes.delete(minute);
    }
  }
}
