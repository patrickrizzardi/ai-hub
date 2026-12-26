// cspell:disable

const READ_COMMANDS: ReadonlySet<string> = new Set([
  'BITCOUNT',
  'DBSIZE',
  'EXISTS',
  'GEODIST',
  'GEOPOS',
  'GET',
  'GETBIT',
  'GETRANGE',
  'HEXISTS',
  'HGET',
  'HGETALL',
  'HKEYS',
  'HLEN',
  'HMGET',
  'HSCAN',
  'HSTRLEN',
  'HVALS',
  'INFO',
  'LINDEX',
  'LLEN',
  'LPOS',
  'LRANGE',
  'MGET',
  'PEXPIRETIME',
  'PFCOUNT',
  'PING',
  'PTTL',
  'RANDOMKEY',
  'SCAN',
  'SCARD',
  'SISMEMBER',
  'SMEMBERS',
  'SMISMEMBER',
  'SRANDMEMBER',
  'SSCAN',
  'STRLEN',
  'TIME',
  'TTL',
  'TYPE',
  'XLEN',
  'XRANGE',
  'XREVRANGE',
  'ZCARD',
  'ZCOUNT',
  'ZLEXCOUNT',
  'ZRANGE',
  'ZRANGEBYLEX',
  'ZRANGEBYSCORE',
  'ZRANK',
  'ZREVRANGE',
  'ZREVRANGEBYSCORE',
  'ZREVRANK',
  'ZSCAN',
  'ZSCORE',
]);

export type ParsedCommand = { ok: true; args: Array<string> } | { ok: false; error: string };

export const parseCommand = (text: string): ParsedCommand => {
  const args: Array<string> = [];
  let current = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote === null) {
      if (char === '"' || char === "'") {
        quote = char;
        inWord = true;
      } else if (/\s/.test(char)) {
        if (inWord) args.push(current);
        current = '';
        inWord = false;
      } else {
        current += char;
        inWord = true;
      }
    } else if (char === quote) {
      quote = null;
    } else if (char === '\\' && quote === '"' && index + 1 < text.length) {
      index += 1;
      current += text.charAt(index);
    } else {
      current += char;
    }
  }
  if (quote !== null) return { ok: false, error: 'A quote in the command is not closed' };
  if (inWord) args.push(current);
  const [name] = args;
  if (name === undefined) return { ok: false, error: 'The command is empty' };
  if (!READ_COMMANDS.has(name.toUpperCase())) {
    return {
      ok: false,
      error: `${name.toUpperCase()} is not a command this tool sends. The read commands it sends: ${[...READ_COMMANDS].join(', ')}`,
    };
  }
  return { ok: true, args };
};
