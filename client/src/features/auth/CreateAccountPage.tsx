import type { ReactElement, ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { inBackground } from '@/lib/background';
import { PASSWORD_MIN } from '@shared/validation/Auth';

import { ApiError } from '../library/api/http';
import { returnPath } from './AuthGate';
import { useSignUp } from './api/session';
import { AuthCard } from './components/AuthCard';
import { AuthField, linkLook } from './components/AuthField';
import type { Refusal } from './logic/refusal';
import { refusalOf } from './logic/refusal';

/*
 * Create account (docs/mockups/login.html, states 4 and 5). The cursor starts in Name. Every error
 * the hub gives shows at once under its own field, and the cursor goes to the first; the password's
 * error stands in for its hint. A refusal that names no field (too many attempts, the hub
 * unreachable) shows in the banner, which takes the cursor. An email that already has an account says so under Email, with a
 * link to sign in. Success signs the new user in and goes where the visit was headed, or to the app.
 */

type SignUpField = 'name' | 'email' | 'password';
const fields: ReadonlyArray<SignUpField> = ['name', 'email', 'password'];
const none: Refusal<SignUpField> = { fields: {}, banner: [] };

export const CreateAccountPage = (): ReactElement => {
  const signUp = useSignUp();
  const navigate = useNavigate();
  const location = useLocation();
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    banner: useRef<HTMLDivElement>(null),
  };
  const bannerId = useId();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [refusal, setRefusal] = useState(none);
  // a 409: the email belongs to an account, and its error carries a link to sign in
  const [taken, setTaken] = useState<string | null>(null);
  const [focusNext, setFocusNext] = useState<SignUpField | 'banner' | null>(null);

  useEffect(() => {
    if (focusNext === null || signUp.isPending) {
      return;
    }
    refs[focusNext].current?.focus();
    setFocusNext(null);
    // the refs never change; the effect runs when a field is due the cursor or the form comes back
  }, [focusNext, signUp.isPending]);

  const submit = (): void => {
    setRefusal(none);
    setTaken(null);
    signUp.mutate(form, {
      onSuccess: () => {
        inBackground(Promise.resolve(navigate(returnPath(location.state), { replace: true })));
      },
      onError: (error) => {
        if (error instanceof ApiError && error.status === 409) {
          setTaken(error.message);
          setFocusNext('email');
          return;
        }
        const next = refusalOf(error, fields);
        setRefusal(next);
        setFocusNext(fields.find((field) => next.fields[field] !== undefined) ?? 'banner');
      },
    });
  };

  const emailError: ReactNode =
    taken === null ? (
      refusal.fields.email
    ) : (
      <>
        {taken}{' '}
        <Link to="/signin" state={location.state} className={linkLook}>
          Sign in
        </Link>
      </>
    );

  return (
    <AuthCard
      title="Create your account"
      submitLabel="Create account"
      busyLabel="Creating account…"
      busy={signUp.isPending}
      banner={refusal.banner}
      bannerId={bannerId}
      bannerRef={refs.banner}
      onSubmit={submit}
      foot={
        <>
          Already have an account?{' '}
          <Link to="/signin" state={location.state} className={linkLook}>
            Sign in
          </Link>
        </>
      }
    >
      <AuthField
        label="Name"
        inputRef={refs.name}
        autoFocus
        name="name"
        type="text"
        autoComplete="name"
        value={form.name}
        error={refusal.fields.name}
        onChange={(event) => setForm({ ...form, name: event.target.value })}
      />
      <AuthField
        label="Email"
        inputRef={refs.email}
        name="email"
        type="email"
        autoComplete="email"
        spellCheck={false}
        value={form.email}
        error={emailError}
        onChange={(event) => setForm({ ...form, email: event.target.value })}
      />
      <AuthField
        label="Password"
        inputRef={refs.password}
        name="password"
        type="password"
        autoComplete="new-password"
        value={form.password}
        hint={`At least ${PASSWORD_MIN} characters.`}
        error={refusal.fields.password}
        onChange={(event) => setForm({ ...form, password: event.target.value })}
      />
    </AuthCard>
  );
};
