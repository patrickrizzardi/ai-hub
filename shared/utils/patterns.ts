export const UUID_PATTERN_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const UUID_PATTERN = new RegExp(`^${UUID_PATTERN_SOURCE}$`, 'i');
export const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
