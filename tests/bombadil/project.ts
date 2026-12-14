export const DESTRUCTIVE_NAME_PATTERN = /^\s*(sign out|log out|logout)\s*$/i;

interface ExpectedFailedRequest {
  readonly status: number;
  readonly urlPattern: RegExp;
}

const BACKUP_SETTINGS_PATH = /\/api\/v1\/backup$/;
const FORBIDDEN_STATUS = 403;

export const EXPECTED_FAILED_REQUESTS: ReadonlyArray<ExpectedFailedRequest> = [
  { status: FORBIDDEN_STATUS, urlPattern: BACKUP_SETTINGS_PATH },
];
