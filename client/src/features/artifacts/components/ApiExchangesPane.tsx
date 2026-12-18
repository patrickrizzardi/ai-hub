import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import type { RecordedBody, RecordedExchange } from '@shared/validation/ApiExchanges';

import { useApiExchanges } from '../api/exchanges';
import { bodyNotice, gotWords, isFailure, isRedacted, passedWords } from '../logic/exchanges';
import type { ArtifactFrame } from '../api/types';

const HeaderList = ({
  headers,
}: {
  readonly headers: ReadonlyArray<readonly [string, string]>;
}): ReactElement | null =>
  headers.length === 0 ? null : (
    <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 font-mono text-label leading-normal">
      {headers.map(([name, value], index) => (
        <div key={`${name}-${index}`} className="contents">
          <dt className="text-dim">{name}</dt>
          <dd className={cx('m-0 break-all', isRedacted(value) ? 'text-dim italic' : 'text-prose')}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );

const BodyBlock = ({ body }: { readonly body: RecordedBody | null }): ReactElement => {
  if (body === null || (body.text === '' && !body.binary)) {
    return <p className="m-0 text-label text-dim">No body.</p>;
  }
  const notice = bodyNotice(body);
  return (
    <>
      {body.binary ? null : (
        <pre className="m-0 max-h-[220px] overflow-auto rounded-control bg-bg px-2 py-1.5 font-mono text-label leading-normal break-words whitespace-pre-wrap text-prose ring-1 ring-line">
          {body.text}
        </pre>
      )}
      {notice === null ? null : <p className="m-0 text-label text-dim">{notice}</p>}
    </>
  );
};

const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactElement | Array<ReactElement | null>;
}): ReactElement => (
  <section className="grid min-w-0 content-start gap-1.5">
    <h4 className="m-0 text-micro font-semibold tracking-wide text-dim uppercase">{title}</h4>
    {children}
  </section>
);

const Detail = ({ exchange }: { readonly exchange: RecordedExchange }): ReactElement => (
  <div className="grid grid-cols-2 gap-4 border-t border-line bg-surface-2 px-4 py-3 max-sm:grid-cols-1">
    <Section title="Request">
      <p className="m-0 font-mono text-label break-all text-fg">
        {exchange.request.method} {exchange.request.path}
      </p>
      <HeaderList headers={exchange.request.headers} />
      <BodyBlock body={exchange.request.body} />
    </Section>
    <Section title="Response">
      {exchange.response === null ? (
        <p className="m-0 text-label text-crit">
          No answer{exchange.error === null ? '' : `: ${exchange.error}`}
        </p>
      ) : (
        <p className="m-0 font-mono text-label text-fg">
          {exchange.response.status} {exchange.response.statusText}
          <span className="text-dim"> · {exchange.durationMs} ms</span>
        </p>
      )}
      {exchange.response === null ? null : <HeaderList headers={exchange.response.headers} />}
      {exchange.response === null ? null : <BodyBlock body={exchange.response.body} />}
    </Section>
  </div>
);

const Row = ({ exchange }: { readonly exchange: RecordedExchange }): ReactElement => {
  const [open, setOpen] = useState(false);
  const failed = isFailure(exchange);
  const detailId = `api-exchange-${exchange.index}`;
  return (
    <li className={cx('border-b border-line last:border-b-0', failed && 'bg-crit-wash')}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen((held) => !held)}
        className={cx(
          'grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_72px_88px_24px] items-center gap-3 border-0 border-l-[3px] bg-transparent py-2 pr-3 pl-3 text-left text-ui text-fg hover:bg-hover max-sm:grid-cols-[16px_minmax(0,1fr)_64px_64px_24px]',
          failed ? 'border-l-crit' : 'border-l-transparent',
        )}
      >
        <Icon
          name="chevron"
          size={13}
          className={cx('text-dim transition-transform', open && 'rotate-90')}
        />
        <span
          className={cx('min-w-0 sm:truncate', failed && 'font-semibold')}
          title={exchange.caption}
        >
          {exchange.caption}
        </span>
        <span className="font-mono text-label text-dim">
          <span className="sr-only">Expected </span>
          {exchange.expectedStatus}
        </span>
        <span
          className={cx(
            'font-mono text-label whitespace-nowrap',
            failed ? 'font-semibold text-crit' : 'text-prose',
          )}
        >
          <span className="sr-only">Got </span>
          {gotWords(exchange)}
        </span>
        <span className="flex justify-end">
          <span className="sr-only">{failed ? 'Failed' : 'Passed'}</span>
          {failed ? (
            <Icon name="crossCircle" size={18} className="text-crit" />
          ) : (
            <Icon name="checkCircle" size={18} className="text-ok" />
          )}
        </span>
      </button>
      {open ? (
        <div id={detailId}>
          <Detail exchange={exchange} />
        </div>
      ) : null}
    </li>
  );
};

export const ApiExchangesPane = ({ frame }: { readonly frame: ArtifactFrame }): ReactElement => {
  const exchanges = useApiExchanges(frame.content);
  if (exchanges.isPending) {
    return (
      <div
        role="status"
        className="flex size-full items-center justify-center gap-2 text-ui text-dim"
      >
        <Spinner size={13} label="Loading the recording" />
        Loading the recording…
      </div>
    );
  }
  if (exchanges.isError) {
    return (
      <div className="grid size-full place-content-center justify-items-center gap-2 px-4 text-center">
        <span role="alert" className="flex items-center gap-2 text-ui font-medium text-fg">
          <Icon name="crossCircle" size={15} className="text-crit" />
          The recording didn’t load
        </span>
        <span className="max-w-[420px] text-label leading-normal text-dim">
          {exchanges.error.message}
        </span>
        <Button variant="secondary" size="sm" onClick={() => void exchanges.refetch()}>
          <Icon name="retry" size={13} />
          Try again
        </Button>
      </div>
    );
  }
  const { summary } = exchanges.data;
  const allPassed = summary.failed === 0;
  return (
    <div className="size-full overflow-auto bg-bg p-4 max-sm:p-2">
      <div className="mx-auto grid max-w-[880px] gap-3">
        <h3
          className={cx(
            'm-0 flex items-center gap-2 text-title font-semibold',
            allPassed ? 'text-ok' : 'text-crit',
          )}
        >
          <Icon name={allPassed ? 'checkCircle' : 'crossCircle'} size={22} />
          {passedWords(summary)}
        </h3>
        <div className="overflow-hidden rounded-control bg-surface ring-1 ring-line-strong">
          <div
            aria-hidden="true"
            className="grid grid-cols-[16px_minmax(0,1fr)_72px_88px_24px] gap-3 border-b border-line py-1.5 pr-3 pl-[15px] text-micro font-semibold tracking-wide text-dim uppercase max-sm:grid-cols-[16px_minmax(0,1fr)_64px_64px_24px]"
          >
            <span />
            <span>Call</span>
            <span>Expected</span>
            <span>Got</span>
            <span />
          </div>
          <ul aria-label="API calls" className="m-0 list-none p-0">
            {exchanges.data.exchanges.map((exchange) => (
              <Row key={exchange.index} exchange={exchange} />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};
