import type { BrowserAllowedHostView } from '@shared/validation/BrowserAllowedHost';

import { describeFailure } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';

const DEFAULT_HTTPS_PORT = 443;

export const entryText = ({ host, port }: BrowserAllowedHostView): string =>
  port === DEFAULT_HTTPS_PORT ? host : `${host}:${port}`;

const refusalText = (error: ApiError): string =>
  error.issues.map((issue) => issue.message).join(' ') || error.message;

export const failureText = (error: ApiError): string =>
  error.status >= 400 && error.status < 500 ? refusalText(error) : describeFailure(error).message;
