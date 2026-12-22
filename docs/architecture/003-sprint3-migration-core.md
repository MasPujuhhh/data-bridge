# ADR-003: Sprint 3 Migration Core (Transformers, Batch I/O, Planner, Executor & Dry-Run)

## Context

Sprint 3 moves DataBridge from schema introspection and static mapping validation into bounded data movement and runtime dry-run verification without loading entire tables into application memory.

## Key Architecture Decisions

### 1. Keyset Pagination as Primary Batch Reader Strategy
- `buildMigrationPlan` selects **keyset cursor pagination** whenever a source table has a primary key (single or composite) or a `NOT NULL` unique constraint.
- PostgreSQL and MySQL/MariaDB adapters execute `WHERE (pk1, pk2) > (cursor1, cursor2) ORDER BY pk1 ASC, pk2 ASC LIMIT batchSize + 1` using parameterized queries and safely quoted identifiers.
- Requesting `batchSize + 1` rows determines `hasMore` accurately without an extra trailing empty round-trip query.
- Tables without a PK or non-null unique key fall back to deterministic `OFFSET` pagination with an explicit `PAGINATION_FALLBACK` warning in the plan.

### 2. Transactional, Parameter-Chunked Batch Writer
- `writeBatch` in both `PostgresAdapter` and `MySqlAdapter` wraps all multi-row `INSERT` statements in a per-batch transaction (`BEGIN` / `COMMIT` / `ROLLBACK`), preventing partial batch writes on error.
- Statements are automatically chunked under a safe ceiling of `30,000` bound parameters per statement (well below PostgreSQL and MySQL's 65,535 parameter limit).

### 3. Dry-Run as Default Execution Mode
- `buildMigrationPlan` defaults to `mode: 'dry-run'`.
- `MigrationExecutor` reads real bounded batches from `sourceAdapter`, applies all transformations, validates target `NOT NULL`, `maxLength`, and `enum` constraints, captures bounded sample output rows, and **never invokes `targetAdapter.writeBatch`** in dry-run mode.

### 4. Security-First Declarative `custom_expression` & Strict `string_to_uuid`
- `@databridge/transformers` implements `custom_expression` using an explicit allowlist of safe declarative operations (`concat`, `template`, `lower`, `upper`, `trim`, `coalesce`, `replace`, `substring`) — never `eval()`, `new Function()`, or arbitrary SQL execution.
- `string_to_uuid` validates and preserves existing UUID strings only; ID-rewriting transforms (`generate_uuid`, `generate_cuid`, `int_to_uuid`, `uuid_to_cuid`) explicitly fail fast until Sprint 4 wires the durable ID Mapping Registry so foreign keys can never be silently corrupted.

## Known Trade-offs & Upcoming Sprints
- Table execution order currently follows the mapping rule order; Sprint 4 introduces the Foreign Key Dependency Graph (topological sort + cycle detection) and durable ID Mapping Registry.
- Existing-row matching and conflict policies are introduced in Sprint 5 (Merge Engine); Sprint 3 performs clean batch inserts only.
- Checkpointing and resume across process restarts are introduced in Sprint 6.
