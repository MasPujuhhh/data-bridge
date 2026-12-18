export { PostgresAdapter, PostgresAdapterFactory } from './postgres-adapter.js';
export {
  assemblePgTables,
  isPgAutoIncrement,
  mapPgReferentialAction,
  normalizePgType,
  quotePgIdentifier,
  type PgColumnRow,
  type PgConstraintColumnRow,
  type PgForeignKeyRow,
  type PgIndexRow,
  type PgTableRow,
} from './schema-mapper.js';
