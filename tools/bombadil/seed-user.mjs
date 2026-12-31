import { signUp } from '../../server/modules/auth/users';
import { errorText } from '../../shared/utils/errorText';

const readRequired = (name) => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Set it for the run: tests/bombadil/config.json and this script read the sign-in of the account the run explores as. Hard-coding it is not a fix.`,
    );
  }
  return value;
};

try {
  await signUp({
    name: 'Bombadil',
    email: readRequired('BOMBADIL_HUB_EMAIL'),
    password: readRequired('BOMBADIL_HUB_PASSWORD'),
  });
  process.exit(0);
} catch (error) {
  console.error(
    `Creating the exploring account failed: ${errorText(error)} The run needs this account to sign in. Use an empty database: reusing an existing one is not a fix.`,
  );
  process.exit(1);
}
