import * as v from 'valibot';

const BROWSER_HOST_ENTRY_MAX_LENGTH = 2048;

export const BrowserAllowedHostInputSchema = v.strictObject({
  host: v.pipe(
    v.string('host must be text'),
    v.trim(),
    v.nonEmpty('host must not be empty'),
    v.maxLength(BROWSER_HOST_ENTRY_MAX_LENGTH, 'host is too long'),
  ),
});

export const BrowserAllowedHostViewSchema = v.object({
  id: v.number(),
  projectId: v.number(),
  host: v.string(),
  port: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type BrowserAllowedHostView = v.InferOutput<typeof BrowserAllowedHostViewSchema>;

export interface BrowserAllowedHostAttributes {
  id: number;
  projectId: number;
  userId: number;
  host: string;
  port: number;
  createdAt: Date;
  updatedAt: Date;
}
