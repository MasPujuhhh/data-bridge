# ADR-005: Sprint 5 Merge Engine & Sprint 6 Production Readiness

## Context

Real-world production migrations frequently merge source records into populated destination databases (requiring duplicate detection, safe conflict resolution, and existing ID reuse for child FKs), recover from mid-flight transient failures via checkpoints/resume, and prove data integrity afterward via independent post-migration validation.

## Key Architecture Decisions

### 1. Safe-by-Default Merge Engine (`@databridge/merge-engine`)
- **Default conflict policy is `'preserve_destination'`**: production data is never silently overwritten.
- Supports `primary_key`, `unique_column`, `composite_key`, `custom_rule` (trim/case-insensitive), and `none` matching strategies, plus table-level and per-column conflict policies (`preserve_destination`, `overwrite_with_source`, `update_if_empty`, `custom`) and missing-record policies (`insert` | `skip`).
- **Hard integrity guards**:
  - Ambiguous target matches (`> 1` destination row matching a single key) are never silently resolved — rejected with `AMBIGUOUS_MERGE_MATCH`.
  - Duplicate source match keys are detected across batches and rejected with `DUPLICATE_SOURCE_RECORD`.
  - Matched destination IDs are always registered in `IdMappingRegistry` (`matchType: 'matched'`) before child tables execute, so dependent foreign keys automatically point to the reused destination ID.

### 2. Durable Checkpoints, Bounded Retries, and Resume
- `SqliteCheckpointStore` persists per-table cursors and counters (`batchesProcessed`, `rowsRead`, `rowsInserted`, `rowsMatched`, `rowsUpdated`, `rowsSkipped`, `rowsFailed`) to WAL-mode SQLite after each batch.
- `MigrationExecutor` retries ONLY transient `BatchIoError` operations with exponential backoff (never retries data integrity errors) and resumes interrupted tables from their saved `lastCursor` while skipping already-completed tables.

### 3. Independent Post-Migration Validation (`@databridge/validators`)
- `validateMigration` verifies:
  1. Source vs destination row counts & execution error reconciliation.
  2. Foreign key referential integrity via destination anti-join queries (`ORPHAN_FOREIGN_KEY`).
  3. Duplicate groups on merge match keys & unique constraints (`DUPLICATE_TARGET_RECORDS`).
  4. `NOT NULL` constraint integrity (`NULLABILITY_VIOLATION`).
- `generateMigrationReport` combines plan, execution, and validation results into a single auditable `MigrationReport` with verdict (`SUCCESS`, `DRY_RUN_PASSED`, `FAILED`, `CANCELLED`, `VALIDATION_FAILED`) and Markdown export.
