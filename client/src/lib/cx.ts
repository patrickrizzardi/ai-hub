type ClassPart = string | false | null | undefined;

/** Joins class names, skipping the falsy ones, so a conditional reads `cond && 'class'`. */
export const cx = (...parts: Array<ClassPart>): string => parts.filter(Boolean).join(' ');
