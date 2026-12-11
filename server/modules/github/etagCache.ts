import { createHash } from 'node:crypto';

export interface CachedAnswer {
  etag: string;
  text: string;
  link: string | null;
}

export const MAX_CACHED_CHARACTERS = 32_000_000;

export const tokenFingerprint = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 16);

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
    if (previous !== undefined) this.characters -= previous.text.length;
    this.answers.delete(key);
    if (answer.text.length > this.maxCharacters) return;
    this.answers.set(key, answer);
    this.characters += answer.text.length;
    for (const [oldestKey, oldest] of this.answers) {
      if (this.characters <= this.maxCharacters) break;
      this.answers.delete(oldestKey);
      this.characters -= oldest.text.length;
    }
  }

  size(): number {
    return this.answers.size;
  }
}
