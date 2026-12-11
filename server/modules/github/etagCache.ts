import { createHash } from 'node:crypto';

export interface CachedAnswer {
  etag: string;
  text: string;
  link: string | null;
}

export const MAX_CACHED_CHARACTERS = 32_000_000;

export const tokenFingerprint = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 16);

const charactersHeld = (key: string, answer: CachedAnswer): number =>
  key.length + answer.etag.length + answer.text.length + (answer.link?.length ?? 0);

export class EtagCache {
  private readonly answers = new Map<string, CachedAnswer>();
  private characters = 0;

  constructor(private readonly maxCharacters: number = MAX_CACHED_CHARACTERS) {}

  get(token: string, url: string): CachedAnswer | undefined {
    const key = `${tokenFingerprint(token)}:${url}`;
    const found = this.answers.get(key);
    if (found === undefined) return undefined;
    this.answers.delete(key);
    this.answers.set(key, found);
    return found;
  }

  set(token: string, url: string, answer: CachedAnswer): void {
    const key = `${tokenFingerprint(token)}:${url}`;
    const previous = this.answers.get(key);
    if (previous !== undefined) this.characters -= charactersHeld(key, previous);
    this.answers.delete(key);
    const cost = charactersHeld(key, answer);
    if (cost > this.maxCharacters) return;
    this.answers.set(key, answer);
    this.characters += cost;
    for (const [oldestKey, oldest] of this.answers) {
      if (this.characters <= this.maxCharacters) break;
      this.answers.delete(oldestKey);
      this.characters -= charactersHeld(oldestKey, oldest);
    }
  }

  size(): number {
    return this.answers.size;
  }
}
