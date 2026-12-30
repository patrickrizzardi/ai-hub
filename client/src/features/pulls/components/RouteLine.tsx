import type { ReactElement } from 'react';

import { clamp } from '@/lib/clamp';

import { formatClock } from '../../artifacts/logic/proofFrames';
import type { RouteStation } from '../logic/proofModel';

const END_PADDING = 20;

interface RouteLineProps {
  readonly stations: ReadonlyArray<RouteStation>;
  readonly durationSeconds: number;
  readonly currentSeconds: number;
  readonly seekable: boolean;
  readonly onSeek: (seconds: number) => void;
}

const fractionOf = (seconds: number, durationSeconds: number): number =>
  durationSeconds <= 0 ? 0 : clamp(seconds / durationSeconds, 0, 1);

const leftOf = (fraction: number): string =>
  `calc(${END_PADDING}px + (100% - ${END_PADDING * 2}px) * ${fraction})`;

const reached = (station: RouteStation, currentSeconds: number): boolean =>
  station.offsetSeconds <= currentSeconds;

const stationClass = (isReached: boolean): string =>
  isReached
    ? 'bg-acc text-on-acc'
    : 'bg-region text-fg shadow-[inset_0_0_0_3px_var(--color-control-edge)]';

export const RouteLine = ({
  stations,
  durationSeconds,
  currentSeconds,
  seekable,
  onSeek,
}: RouteLineProps): ReactElement => (
  <>
    <div className="relative mt-1.5 h-[110px] px-[50px] max-sm:hidden">
      <div className="relative size-full">
        <div
          aria-hidden="true"
          className="absolute top-11 right-[20px] left-[20px] h-1 rounded-[2px] bg-surface-3"
        />
        <div
          aria-hidden="true"
          style={{
            width: `calc((100% - ${END_PADDING * 2}px) * ${fractionOf(currentSeconds, durationSeconds)})`,
          }}
          className="absolute top-11 left-[20px] h-1 rounded-[2px] bg-acc"
        />
        <div
          aria-hidden="true"
          style={{ left: leftOf(fractionOf(currentSeconds, durationSeconds)) }}
          className="absolute top-[30px] h-8 w-0.5 -translate-x-1/2 bg-fg"
        />
        <ol className="m-0 list-none p-0">
          {stations.map((station, index) => {
            const isReached = reached(station, currentSeconds);
            return (
              <li
                key={station.number}
                style={{ left: leftOf(fractionOf(station.offsetSeconds, durationSeconds)) }}
                className="absolute top-9 w-[120px] -translate-x-1/2 text-center"
              >
                <button
                  type="button"
                  disabled={!seekable}
                  onClick={() => onSeek(station.offsetSeconds)}
                  aria-label={`Go to route ${station.number}, ${station.route}, at ${formatClock(station.offsetSeconds)}`}
                  className="group block w-full cursor-pointer disabled:cursor-default"
                >
                  <span
                    className={`mx-auto grid size-5 place-items-center rounded-round font-mono text-micro font-semibold ${stationClass(isReached)}`}
                  >
                    {station.number}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`mx-auto mt-0.5 block w-px bg-line-strong ${index % 2 === 0 ? 'h-1' : 'h-[30px]'}`}
                  />
                  <span className="mt-0.5 block truncate font-mono text-meta text-fg group-hover:text-acc">
                    {station.route}
                  </span>
                  <span className="block font-mono text-meta text-acc">
                    {formatClock(station.offsetSeconds)}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
    <ol className="m-0 mt-1.5 hidden list-none gap-1 p-0 max-sm:grid">
      {stations.map((station) => (
        <li key={station.number}>
          <button
            type="button"
            disabled={!seekable}
            onClick={() => onSeek(station.offsetSeconds)}
            className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-control bg-surface px-3 text-left text-ui ring-1 ring-line ring-inset disabled:cursor-default"
          >
            <span
              className={`grid size-5 flex-none place-items-center rounded-round font-mono text-micro font-semibold ${stationClass(reached(station, currentSeconds))}`}
            >
              {station.number}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-fg">{station.route}</span>
            <span className="font-mono text-small text-acc">
              {formatClock(station.offsetSeconds)}
            </span>
          </button>
        </li>
      ))}
    </ol>
  </>
);
