# ADR-001: DataBridge Sprint 1 Foundation Architecture

## Context

DataBridge is a hybrid database migration and data merging platform composed of:
1. **Control Plane** (Web UI + NestJS API + metadata store) — manages projects, mappings, plans, agent coordination, and audit/report history.
2. **Execution Plane** (Local Agent) — runs close to source/destination databases (localhost, VPN, private VPC), connects outbound to the Control Plane, keeps DB credentials local whenever possible, inspects schemas, executes migrations, and validates data.

Sprint 1 establishes the foundational monorepo, engine-agnostic contracts, connection lifecycle management, native PostgreSQL and MySQL/MariaDB adapters, schema inspection, and local agent bootstrap.

## Key Architecture Decisions

### 1. Native Database Drivers Behind Engine-Agnostic Contracts
- `@databridge/contracts` defines `DatabaseAdapter`, `AdapterFactory`, `NormalizedSchema`, and typed errors with zero database driver dependencies.
- `@databridge/core` implements `ConnectionManager` via dependency injection (`AdapterFactory` registration), keeping core business logic completely decoupled from `pg` and `mysql2`.
- Database-specific SQL, catalog introspection, type normalization, and identifier quoting remain strictly inside `@databridge/adapter-postgres` and `@databridge/adapter-mysql`.

### 2. PostgreSQL `pg_catalog` over `information_schema`
- PostgreSQL's `information_schema` filters out constraint metadata when the connected user is not the table owner or a superuser.
- Because DataBridge encourages least-privilege database roles (e.g., read-only source credentials), `PostgresAdapter` queries `pg_catalog` directly (`pg_class`, `pg_attribute`, `pg_constraint`, `pg_index`, `pg_type`, `pg_enum`) using parameterized queries.
- Composite foreign keys are resolved using `unnest(con.conkey, con.confkey) WITH ORDINALITY` to preserve exact positional column pairing.

### 3. MySQL & MariaDB Compatibility
- `MySqlAdapter` supports both `mysql` and `mariadb` engines via `mysql2/promise`.
- Introspection queries avoid MySQL-8-only `information_schema.STATISTICS.EXPRESSION` so the same query works cleanly on both MySQL 8.x and MariaDB 10.x/11.x.
- `DATETIME` normalizes to `timestamp` (timezone-naive) while `TIMESTAMP` normalizes to `timestamptz` (UTC-stored), preserving semantic differences for cross-engine migrations.
- `tinyint(1)` and `bit(1)` normalize to `boolean`; wider `tinyint` columns normalize to `smallint`.

### 4. Security-by-Default Connection Handling
- Every adapter enforces bounded `connectTimeoutMs` and `queryTimeoutMs` (`statement_timeout` on PostgreSQL, client query timeout on MySQL).
- `ConnectionManager.withConnection` guarantees `disconnect()` in `finally` to prevent leaked connections.
- `redactConnectionConfig` and `sanitizeErrorMessage` prevent plaintext passwords from appearing in logs or surfaced error objects.
- `apps/agent` CLI reads database passwords from environment variables (`DB_PASSWORD` or `--password-env`) rather than plaintext CLI flags.

## Identified Architectural Risks & Mitigations

| Risk | Impact | Mitigation Strategy |
| --- | --- | --- |
| **Privilege gaps during schema inspection** | Missing FKs or unique constraints causes corrupt dependency graphs or missed duplicate checks. | Use `pg_catalog` in PostgreSQL; surface explicit errors instead of silently ignoring failed catalog queries; add privilege pre-flight checks in later sprints. |
| **Composite PK / FK column ordering mismatch** | Swapped FK column mappings corrupt referential integrity. | Always sort by ordinal/key position (`WITH ORDINALITY` in PG, `ORDINAL_POSITION` / `SEQ_IN_INDEX` in MySQL) and cover with unit + integration tests. |
| **Timezone & type loss across engines** | `DATETIME` vs `TIMESTAMP`, `tinyint(1)` vs `smallint`, unsigned `BIGINT` overflow in JS `number`. | Preserve both `rawType` and `normalizedType` in `ColumnSchema`; in Sprint 3/4 batch readers, keep 64-bit integer IDs as strings (`bigint`/string) to avoid IEEE-754 precision loss. |
| **Credential exposure in logs or errors** | Production DB credentials leaked via driver exception messages or CLI process args. | Mandatory `sanitizeErrorMessage` + `redactConnectionConfig` + env-based secret passing in agent CLI. |
| **Large table memory exhaustion (upcoming sprints)** | Loading entire tables or millions of ID mappings into RAM crashes the agent. | Keep Sprint 1 adapters lightweight with small bounded pools; enforce keyset/cursor batch pagination and durable SQLite/Postgres ID Mapping Registry in Sprints 3–4. |
