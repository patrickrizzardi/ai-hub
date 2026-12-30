import { signUp } from '../server/modules/auth/users';
import User from '../server/database/models/User';

export interface SeedUserArgs {
  user?: string | undefined;
  email?: string | undefined;
  password?: string | undefined;
}

export const userIdOf = async (
  args: SeedUserArgs,
  { signUpIfEmpty }: { signUpIfEmpty: boolean },
): Promise<number> => {
  if (args.user !== undefined) return Number(args.user);
  const users = await User.findAll({ attributes: ['id', 'email'], order: [['id', 'ASC']] });
  if (
    signUpIfEmpty &&
    users.length === 0 &&
    args.email !== undefined &&
    args.password !== undefined
  ) {
    const signedUp = await signUp({ name: 'Dev', email: args.email, password: args.password });
    console.log(`Signed up ${args.email} as user ${signedUp.user.id}`);
    return signedUp.user.id;
  }
  const [only] = users;
  if (only === undefined || users.length > 1) {
    throw new Error(
      `Give --user <id>; users: ${users.map((user) => `${user.id} ${user.email}`).join(', ') || 'none'}`,
    );
  }
  return only.id;
};
