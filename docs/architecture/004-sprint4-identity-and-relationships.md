# ADR-004: Sprint 4 Identity Transformation & Relationship Resolver

## Context

When primary keys change format across a migration (e.g., `SERIAL` -> `UUID`, `UUID` -> `CUID2`), every dependent foreign key across child and grandchild tables (`users` -> `orders` -> `order_items`) must resolve to the exact destination identity. Storing millions of mappings in JS memory risks OOM crashes and loses mappings across retries.

## Key Architecture Decisions

### 1. Durable Disk-Backed ID Mapping Registry (`SqliteIdMappingRegistry`)
- Powered by Node's built-in `node:sqlite` (`DatabaseSync`) with WAL mode (`PRAGMA journal_mode = WAL`) — zero native compilation overhead and safe for millions of rows on disk inside the Local Execution Agent.
- Enforces `PRIMARY KEY (migration_id, source_table, source_id)` with secondary index `(migration_id, target_table, target_id)`.
- **Idempotent retry/resume**: re-registering the exact same `(source_id -> target_id)` succeeds cleanly; attempting to remap an existing `source_id` to a *different* `target_id` rolls back the batch transaction and throws `IdentityMappingError`.
- **Chunked batch lookups**: `lookupBatch` deduplicates keys and queries in 500-key chunks, avoiding N+1 lookups and SQLite variable limits.

### 2. Foreign Key Dependency Graph (`buildDependencyGraph`)
- Builds a directed graph among active mapped tables and executes deterministic Kahn's topological sort (parents always migrate before children).
- Separates self-referencing FKs (e.g., `employees.manager_id -> employees.id`) with an explicit `SELF_REFERENCING_FK` warning instead of blocking non-cyclic tables.
- Isolates multi-table cycles using Tarjan's Strongly Connected Components algorithm and marks cycles as blocking (`CYCLIC_DEPENDENCY_DETECTED`), while identifying whether a nullable FK edge could break the cycle via staged deferred update.
- Flags `MISSING_PARENT_TABLE` whenever a child table is migrated without its referenced parent table.

### 3. Seamless Foreign Key Resolution in Preview, Planner, and Executor
- `previewSchemaMapping` recognizes single-column FKs whose parent table is mapped and whose target FK type matches the mapped parent target PK type (e.g. `orders.user_id` `INT` -> `UUID`), avoiding false `TRANSFORMATION_REQUIRED` errors while emitting `FK_RESOLVED_VIA_ID_MAPPING`.
- `MigrationExecutor` executes batch pre-fetches for existing PK mappings (retry/resume reuse) and parent FK mappings (zero N+1), replaces child FK values with mapped parent IDs, and **fails loudly with `MISSING_REFERENCE_ERROR`** if any orphan FK reference is encountered.
- In `'execute'` mode, `MigrationExecutor` refuses to run any plan requiring ID mapping unless a durable `IdMappingRegistry` is explicitly supplied; in `'dry-run'` mode it simulates FK integrity end-to-end using an ephemeral dry-run registry.

### 4. UUID v4/v5 and CUID2 Generators
- `generate_uuid`, `generate_cuid`, `int_to_uuid` (v4 by default, optional deterministic v5), and `uuid_to_cuid` all check `context.existingTargetId` first so retries, resumes, and Sprint 5 existing-record merge matches always reuse the existing destination ID.
