export interface QuotedText {
  readonly text: string;
  readonly at: number;
}

export interface MessageWithQuote {
  readonly message: string;
  readonly quote: QuotedText | null;
}

export const messageQuoting = (before: string, quoted: string, after = ''): MessageWithQuote => ({
  message: `${before}${quoted}${after}`,
  quote: quoted === '' ? null : { text: quoted, at: before.length },
});

export const fenceQuoteAt = (
  message: string,
  quote: QuotedText | null,
  fence: (text: string) => string,
): string =>
  quote === null
    ? message
    : `${message.slice(0, quote.at)}${fence(quote.text)}${message.slice(quote.at + quote.text.length)}`;
