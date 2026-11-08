import type { ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { inBackground } from '@/lib/background';

import { ApiError } from '../library/api/http';
import { returnPath } from './AuthGate';
import { useSignIn } from './api/session';
import { AuthCard } from './components/AuthCard';
import { AuthField, linkLook } from './components/AuthField';
import type { Refusal } from './logic/refusal';
import { refusalOf } from './logic/refusal';

/*
 * Sign in (docs/mockups/login.html, states 1 to 3). The cursor starts in Email. A wrong email or
 * password gets one message that names neither, in the banner; the email stays, the password is
 * cleared and takes the cursor, and names the banner as its description while it shows. A refusal
 * that names no field (too many attempts, the hub unreachable) puts the cursor on the banner. Success
 * goes where the visit was headed, or to the app.
 */

type SignInField = 'email' | 'password';
const fields: ReadonlyArray<SignInField> = ['email', 'password'];
const none: Refusal<SignInField> = { fields: {}, banner: [] };

export const SignInPage = (): ReactElement => {
  const signIn = useSignIn();
  const navigate = useNavigate();
  const location = useLocation();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const bannerId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [refusal, setRefusal] = useState(none);
  // the banner says the email or password is wrong, which the password field names
  const [wrong, setWrong] = useState(false);
  // what takes the cursor once the form is live again after an answer
  const [focusNext, setFocusNext] = useState<SignInField | 'banner' | null>(null);

  useEffect(() => {
    if (focusNext === null || signIn.isPending) {
      return;
    }
    const target = { email: emailRef, password: passwordRef, banner: bannerRef }[focusNext];
    target.current?.focus();
    setFocusNext(null);
  }, [focusNext, signIn.isPending]);

  const submit = (): void => {
    setRefusal(none);
    setWrong(false);
    signIn.mutate(
      { email, password },
      {
        onSuccess: () => {
          inBackground(Promise.resolve(navigate(returnPath(location.state), { replace: true })));
        },
        onError: (error) => {
          const next = refusalOf(error, fields);
          setRefusal(next);
          if (error instanceof ApiError && error.status === 401) {
            setPassword('');
            setWrong(true);
            setFocusNext('password');
          } else {
            setFocusNext(fields.find((field) => next.fields[field] !== undefined) ?? 'banner');
          }
        },
      },
    );
  };

  return (
    <AuthCard
      title="Sign in to the hub"
      submitLabel="Sign in"
      busyLabel="Signing in…"
      busy={signIn.isPending}
      banner={refusal.banner}
      bannerId={bannerId}
      bannerRef={bannerRef}
      onSubmit={submit}
      foot={
        <>
          New here?{' '}
          <Link to="/signup" state={location.state} className={linkLook}>
            Create an account
          </Link>
        </>
      }
    >
      <AuthField
        label="Email"
        inputRef={emailRef}
        autoFocus
        name="email"
        type="email"
        autoComplete="email"
        spellCheck={false}
        value={email}
        error={refusal.fields.email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <AuthField
        label="Password"
        inputRef={passwordRef}
        name="password"
        type="password"
        autoComplete="current-password"
        value={password}
        error={refusal.fields.password}
        describedBy={wrong ? bannerId : undefined}
        onChange={(event) => setPassword(event.target.value)}
      />
    </AuthCard>
  );
};
