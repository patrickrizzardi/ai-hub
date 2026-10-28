import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

export const UserSchema = v.object({
  id: v.number(),
  email: v.pipe(v.string(), v.email()),
  password: v.string(),
  name: v.string(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// Safe to send to a client: the password never leaves the server.
export const PublicUserSchema = v.omit(UserSchema, ['password']);

export type UserAttributes = v.InferOutput<typeof UserSchema>;

export type UserCreationAttributes = Optional<UserAttributes, 'id' | 'createdAt' | 'updatedAt'>;
