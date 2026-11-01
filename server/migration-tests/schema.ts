import type { Queries, Row } from './db';

/*
 * The public schema as the catalog describes it, in a fixed order, so two databases built by the
 * same migrations compare equal and any difference names the object: tables and their columns,
 * constraints (with whether each is validated), indexes, triggers, functions, enum types, sequences
 * and views.
 */

export type SchemaDump = Record<string, Array<Row>>;

const CATALOG: Record<string, string> = {
  tables: `
    SELECT "table_name", "table_type" FROM "information_schema"."tables"
    WHERE "table_schema" = 'public' ORDER BY 1`,
  columns: `
    SELECT "table_name", "column_name", "ordinal_position", "data_type", "udt_name",
           "is_nullable", "column_default", "character_maximum_length"
    FROM "information_schema"."columns" WHERE "table_schema" = 'public'
    ORDER BY "table_name", "ordinal_position"`,
  constraints: `
    SELECT c."conrelid"::regclass::text AS "table", c."conname", c."contype",
           pg_get_constraintdef(c."oid") AS "definition", c."convalidated", c."condeferrable"
    FROM "pg_constraint" AS c JOIN "pg_namespace" AS n ON n."oid" = c."connamespace"
    WHERE n."nspname" = 'public'
    ORDER BY 1, 2`,
  indexes: `
    SELECT "tablename", "indexname", "indexdef" FROM "pg_indexes" WHERE "schemaname" = 'public'
    ORDER BY 1, 2`,
  triggers: `
    SELECT t."tgrelid"::regclass::text AS "table", t."tgname", pg_get_triggerdef(t."oid") AS "definition"
    FROM "pg_trigger" AS t JOIN "pg_class" AS r ON r."oid" = t."tgrelid"
      JOIN "pg_namespace" AS n ON n."oid" = r."relnamespace"
    WHERE n."nspname" = 'public' AND NOT t."tgisinternal"
    ORDER BY 1, 2`,
  functions: `
    SELECT p."proname", pg_get_functiondef(p."oid") AS "definition"
    FROM "pg_proc" AS p JOIN "pg_namespace" AS n ON n."oid" = p."pronamespace"
    WHERE n."nspname" = 'public'
    ORDER BY 1, 2`,
  enums: `
    SELECT t."typname", e."enumlabel", e."enumsortorder"
    FROM "pg_enum" AS e JOIN "pg_type" AS t ON t."oid" = e."enumtypid"
      JOIN "pg_namespace" AS n ON n."oid" = t."typnamespace"
    WHERE n."nspname" = 'public'
    ORDER BY 1, 3`,
  sequences: `
    SELECT "sequence_name", "data_type" FROM "information_schema"."sequences"
    WHERE "sequence_schema" = 'public' ORDER BY 1`,
  views: `
    SELECT "table_name", "view_definition" FROM "information_schema"."views"
    WHERE "table_schema" = 'public' ORDER BY 1`,
};

export const dumpSchema = async (db: Queries): Promise<SchemaDump> => {
  const dump: SchemaDump = {};
  for (const [part, sql] of Object.entries(CATALOG)) dump[part] = await db.rows(sql);
  return dump;
};
