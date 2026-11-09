import type { FormEvent, ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { PASSWORD_MIN } from '@shared/validation/Auth';

import { Banner } from '../../inbox/components/DetailParts';
import { useChangePassword } from '../api/session';
import { passwordProblems } from '../logic/passwordChange';
import { refusalOf } from '../logic/refusal';
import { AuthField } from './AuthField';

/*
 * The Password card on Settings › Account (docs/mockups/account.html, states 3 to 9). A too-short
 * new password and a confirmation that does not match are caught here on submit, both at once,
 * before anything is sent. The hub then says whether the current password is right: a wrong one is
 * cleared and takes the cursor, and the other two fields keep what was typed. A change signs out
 * every other browser of this user and keeps this one; the green banner says so and stays until a
 * field is typed in again. Nothing typed outlives the request: the mutation is reset once it
 * settles, so its variables leave the mutation cache.
 */

type PasswordField = 'currentPassword' | 'newPassword' | 'confirm';
const order: ReadonlyArray<PasswordField> = ['currentPassword', 'newPassword', 'confirm'];
const hubFields = ['currentPassword', 'newPassword'] as const;

type Errors = Partial<Record<PasswordField, string>>;
type Notice = { readonly tone: 'ok' } | { readonly tone: 'crit'; readonly text: string } | null;

const empty = { currentPassword: '', newPassword: '', confirm: '' };

export const PasswordCard = (): ReactElement => {
  const change = useChangePassword();
  const titleId = useId();
  const refs = {
    currentPassword: useRef<HTMLInputElement>(null),
    newPassword: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
    banner: useRef<HTMLDivElement>(null),
  };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<Notice>(null);
  const [focusNext, setFocusNext] = useState<PasswordField | 'banner' | null>(null);

  useEffect(() => {
    if (focusNext === null || change.isPending) {
      return;
    }
    refs[focusNext].current?.focus();
    setFocusNext(null);
    // the refs never change; the effect runs when a field is due the cursor or the form comes back
  }, [focusNext, change.isPending]);

  const edit = (field: PasswordField, value: string): void => {
    setForm((last) => ({ ...last, [field]: value }));
    if (notice?.tone === 'ok') {
      setNotice(null);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (change.isPending) {
      return;
    }
    setNotice(null);
    const problems: Errors = passwordProblems(form);
    const firstProblem = order.find((field) => problems[field] !== undefined);
    if (firstProblem !== undefined) {
      setErrors(problems);
      setFocusNext(firstProblem);
      return;
    }
    setErrors({});
    change.mutate(
      { currentPassword: form.currentPassword, newPassword: form.newPassword },
      {
        onSuccess: () => {
          setForm(empty);
          setNotice({ tone: 'ok' });
          // the fieldset held the focused field while the change ran, which dropped focus to the
          // page; the cleared form starts again at its first field
          setFocusNext('currentPassword');
        },
        onError: (error) => {
          const refusal = refusalOf(error, hubFields);
          const refused: Errors = refusal.fields;
          setErrors(refused);
          if (refusal.fields.currentPassword !== undefined) {
            setForm((last) => ({ ...last, currentPassword: '' }));
          }
          if (refusal.banner.length > 0) {
            setNotice({ tone: 'crit', text: refusal.banner.join(' ') });
          }
          setFocusNext(order.find((field) => refused[field] !== undefined) ?? 'banner');
        },
        onSettled: () => {
          change.reset();
        },
      },
    );
  };

  const field = (
    name: PasswordField,
    label: string,
    autoComplete: 'current-password' | 'new-password',
  ): ReactElement => (
    <AuthField
      label={label}
      inputRef={refs[name]}
      name={name}
      type="password"
      autoComplete={autoComplete}
      value={form[name]}
      error={errors[name]}
      {...(name === 'newPassword' ? { hint: `At least ${PASSWORD_MIN} characters.` } : {})}
      onChange={(event) => edit(name, event.target.value)}
    />
  );

  return (
    <section
      aria-labelledby={titleId}
      className="max-w-[640px] rounded-control border border-line bg-panel"
    >
      <header className="border-b border-line px-4 py-3.5">
        <h2 id={titleId} className="m-0 text-body leading-[1.25] font-semibold">
          Password
        </h2>
      </header>
      <form noValidate aria-busy={change.isPending} onSubmit={submit} className="m-0">
        {/* spaced by margins, not a gap, so the empty status region below takes no room */}
        <div className="grid p-4">
          <fieldset
            disabled={change.isPending}
            className="m-0 grid max-w-[360px] min-w-0 gap-4 border-0 p-0 max-[760px]:max-w-none"
          >
            {field('currentPassword', 'Current password', 'current-password')}
            {field('newPassword', 'New password', 'new-password')}
            {field('confirm', 'Confirm new password', 'new-password')}
          </fieldset>
          {/* mounted before its text arrives, so screen readers announce the text when it does */}
          <div role="status">
            {notice?.tone === 'ok' ? (
              <div className="mt-4">
                <Banner tone="ok" role="none">
                  Password changed. Your other signed-in browsers were signed out.
                </Banner>
              </div>
            ) : null}
          </div>
          {notice?.tone === 'crit' ? (
            <div ref={refs.banner} tabIndex={-1} className="mt-4 outline-none">
              <Banner tone="crit" role="alert">
                {notice.text}
              </Banner>
            </div>
          ) : null}
        </div>
        <div className="flex justify-end border-t border-line px-4 py-3">
          <Button
            type="submit"
            size="sm"
            aria-disabled={change.isPending}
            className="px-3 py-[7px]"
          >
            {change.isPending ? 'Changing…' : 'Change password'}
          </Button>
        </div>
      </form>
    </section>
  );
};
