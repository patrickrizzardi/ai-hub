import type { FormEvent, ReactElement, ReactNode, Ref } from 'react';
import { useId } from 'react';

import { Button } from '@/components/ui/Button';
import { LogoMark } from '@/components/ui/LogoMark';

import { Banner } from '../../inbox/components/DetailParts';

/*
 * The sign-in and sign-up card (docs/mockups/login.html): the mark and title, the fields, a red
 * banner for a refusal that names no field, the full-width button, and a footer linking the other
 * page. Native validation is off; the hub's messages are the ones shown. While the hub has not
 * answered, the fields are held (a disabled fieldset) and the button says what is happening. The
 * banner can take focus (tabIndex -1), so a refusal that names no field has somewhere for the cursor
 * to go when the fieldset comes back, instead of the page's body.
 */

interface AuthCardProps {
  readonly title: string;
  readonly submitLabel: string;
  readonly busyLabel: string;
  readonly busy: boolean;
  /** Messages for the banner above the button; nothing shows while it is empty. */
  readonly banner: ReadonlyArray<string>;
  /** The banner's id, for a field that names it as its description. */
  readonly bannerId: string;
  /** The banner, for the page to move the cursor to. */
  readonly bannerRef: Ref<HTMLDivElement>;
  readonly onSubmit: () => void;
  /** The fields, each an AuthField. */
  readonly children: ReactNode;
  /** The footer line, with its link to the other page. */
  readonly foot: ReactNode;
}

export const AuthCard = ({
  title,
  submitLabel,
  busyLabel,
  busy,
  banner,
  bannerId,
  bannerRef,
  onSubmit,
  children,
  foot,
}: AuthCardProps): ReactElement => {
  const titleId = useId();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!busy) {
      onSubmit();
    }
  };
  return (
    <main className="grid min-h-full place-items-center bg-region px-4 py-12 max-[760px]:items-start">
      <section
        aria-labelledby={titleId}
        className="w-full max-w-[360px] rounded-control border border-line bg-panel"
      >
        <header className="grid justify-items-start gap-4 border-b border-line px-5 pt-[22px] pb-[18px]">
          <LogoMark size="lg" />
          <h1 id={titleId} className="m-0 text-title font-semibold tracking-[-0.01em]">
            {title}
          </h1>
        </header>
        <form noValidate aria-busy={busy} onSubmit={submit} className="m-0 grid gap-4 p-5">
          <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
            {children}
          </fieldset>
          {banner.length === 0 ? null : (
            <div id={bannerId} ref={bannerRef} tabIndex={-1} className="outline-none">
              <Banner tone="crit" role="alert">
                {banner.join(' ')}
              </Banner>
            </div>
          )}
          <Button type="submit" aria-disabled={busy} className="mt-1 w-full py-[11px]">
            {busy ? busyLabel : submitLabel}
          </Button>
        </form>
        <p className="m-0 border-t border-line px-5 py-3.5 text-ui leading-normal text-dim">
          {foot}
        </p>
      </section>
    </main>
  );
};
