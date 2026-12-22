import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS_FOLDER = 'server/database/migrations';
const MIGRATION_EXTENSION = '.ts';
const LAST_NUMBERED_MIGRATION = 184;
const LEGACY_NAME_PATTERN = /^(\d+)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const INDEX_FILE_NAME = `index${MIGRATION_EXTENSION}`;
const MIGRATION_NAME_PATTERN = /^(\d{4}_\d{2}_\d{2}_\d{6})_([a-z][a-z0-9]*(?:_[a-z0-9]+)*)$/;
const INDEX_ENTRY_PATTERN = /^\s*'([^']+)':\s*await import\('\.\/([^']+)'\),?\s*$/gm;
const FAILED_MESSAGE = [
  'migration names are broken (see above).',
  `Fix the root cause: name every migration file YYYY_MM_DD_HHMMSS_snake_name${MIGRATION_EXTENSION}, with the UTC time you create it, so parallel branches never pick the same name, and, where the folder has ${INDEX_FILE_NAME}, register it there under the same name as its file (without ${MIGRATION_EXTENSION}) importing that file.`,
  `These are not fixes: renumbering to a sequence, raising LAST_NUMBERED_MIGRATION, copying a timestamp from another migration, loosening a pattern in this check, or leaving a migration out of the index.`,
  `Only the migrations numbered 0 to ${LAST_NUMBERED_MIGRATION} may keep their <number>-name form, because renaming an applied migration makes a migrated database run it again. A new migration, and one you find numbered above ${LAST_NUMBERED_MIGRATION}, is renamed to a stamp from \`date -u +%Y_%m_%d_%H%M%S\`.`,
].join('\n');

const isRealUtcTimestamp = (timestamp) => {
  const digits = timestamp.replaceAll('_', '');
  const [, year, month, day, hour, minute, second] =
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(digits) ?? [];
  const parsed = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().replaceAll(/[-:T]|\.000Z/g, '') === digits
  );
};

const listProblems = (rootDirectory) => {
  const folder = path.join(rootDirectory, MIGRATIONS_FOLDER);
  if (!existsSync(folder)) return [];
  const migrationFiles = readdirSync(folder).filter(
    (name) => name !== INDEX_FILE_NAME && !name.startsWith('.'),
  );
  const problems = [];
  const fileNamesByTimestamp = new Map();

  for (const fileName of migrationFiles) {
    const migrationName = fileName.endsWith(MIGRATION_EXTENSION)
      ? fileName.slice(0, -MIGRATION_EXTENSION.length)
      : null;
    const legacyNumber =
      migrationName === null ? undefined : LEGACY_NAME_PATTERN.exec(migrationName)?.[1];
    if (legacyNumber !== undefined && Number(legacyNumber) <= LAST_NUMBERED_MIGRATION) continue;
    const match = migrationName === null ? null : MIGRATION_NAME_PATTERN.exec(migrationName);
    if (match === null) {
      problems.push(
        `${MIGRATIONS_FOLDER}/${fileName}: not named YYYY_MM_DD_HHMMSS_snake_name${MIGRATION_EXTENSION}`,
      );
      continue;
    }
    const timestamp = match[1];
    if (!isRealUtcTimestamp(timestamp)) {
      problems.push(
        `${MIGRATIONS_FOLDER}/${fileName}: ${timestamp} is not a real UTC date and time`,
      );
    }
    fileNamesByTimestamp.set(timestamp, [...(fileNamesByTimestamp.get(timestamp) ?? []), fileName]);
  }
  for (const [timestamp, fileNames] of fileNamesByTimestamp) {
    if (fileNames.length > 1) {
      problems.push(
        `${MIGRATIONS_FOLDER}: timestamp ${timestamp} is shared by ${fileNames.join(', ')}`,
      );
    }
  }

  const indexPath = path.join(folder, INDEX_FILE_NAME);
  if (!existsSync(indexPath)) return problems;
  const entries = [...readFileSync(indexPath, 'utf8').matchAll(INDEX_ENTRY_PATTERN)].map(
    (match) => ({ key: match[1], importedFile: match[2] }),
  );
  const keys = entries.map((entry) => entry.key);
  for (const { key, importedFile } of entries) {
    if (importedFile !== `${key}${MIGRATION_EXTENSION}`) {
      problems.push(
        `${MIGRATIONS_FOLDER}/${INDEX_FILE_NAME}: key '${key}' imports './${importedFile}', not './${key}${MIGRATION_EXTENSION}'`,
      );
    }
    if (!migrationFiles.includes(importedFile)) {
      problems.push(
        `${MIGRATIONS_FOLDER}/${INDEX_FILE_NAME}: key '${key}' imports './${importedFile}', which does not exist`,
      );
    }
  }
  for (const fileName of migrationFiles) {
    if (!keys.includes(fileName.slice(0, -MIGRATION_EXTENSION.length))) {
      problems.push(
        `${MIGRATIONS_FOLDER}/${fileName}: has no entry under its own name in ${INDEX_FILE_NAME}`,
      );
    }
  }
  return problems;
};

const problems = listProblems(process.argv[2] ?? '.');
for (const problem of problems) {
  console.error(problem);
}
if (problems.length > 0) {
  console.error(FAILED_MESSAGE);
}
process.exit(problems.length === 0 ? 0 : 1);
