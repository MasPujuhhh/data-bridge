# ADR-002: Sprint 2 Schema Mapping & Compatibility Engine

## Context

DataBridge must migrate data between heterogeneous engines and differing schemas (e.g., MySQL `INT AUTO_INCREMENT` -> PostgreSQL `UUID`, renamed tables/columns, many-to-one and one-to-many column mappings) without silently corrupting or dropping data.

Sprint 2 introduces `@databridge/schema-engine` — a pure, database-driver-independent package operating solely on `NormalizedSchema` and `SchemaMappingConfig` from `@databridge/contracts`.

## Key Architecture Decisions

### 1. Conservative Auto-Mapping (Never Guess Identity Transformations)
- `generateDefaultMapping` matches tables and columns by name (exact by default; optional case-insensitive).
- It intentionally assigns `identity` / `rename_column` and **never silently auto-selects `generate_uuid` or `int_to_uuid`** on primary keys.
- When `previewSchemaMapping` runs, any type mismatch (e.g., `integer` PK -> `uuid` PK) surfaces an explicit `TRANSFORMATION_REQUIRED` error with recommended transforms (`int_to_uuid`, `generate_uuid`), forcing explicit user confirmation before execution.

### 2. Strict Semantic Distinction: `string_to_uuid` vs `generate_uuid` / `int_to_uuid`
- `string_to_uuid` validates and preserves an existing UUID string; applying it to an `integer` column is rejected as `incompatible`.
- `generate_uuid` and `int_to_uuid` generate/convert new UUID identities and automatically flag `primaryKeyTransformationRequired: true` when applied to a target primary key, signaling the Sprint 4 ID Mapping Registry and Relationship Resolver.

### 3. First-Class Safety Checks in `previewSchemaMapping`
Before any rows are read or written, the preview engine detects:
- Missing source/target tables and columns (`error`).
- Duplicate target table or duplicate target column mappings (`error`).
- Unmapped required target columns (`NOT NULL`, no default, not auto-increment) (`error`).
- Many-to-one column mappings without a combining transformation (`custom_expression` or `mapping`) (`error`).
- Incompatible types or missing required transforms (`error`).
- Lossy conversions (narrowing integers, `text` -> bounded `varchar`, `varchar(500)` -> `varchar(100)`, `timestamptz` -> `timestamp`, decimal precision/scale narrowing) (`warning`).
- Nullability tightening (`nullable` source -> `NOT NULL` target without `defaultValue` or `null_to_default`) (`warning`).
- Enum subset mismatches (source enum values absent in target enum) (`warning`).

## Trade-offs & Future Extensions
- Static analysis cannot guarantee runtime value validity for `custom_expression` or `string_to_uuid`; those are explicitly annotated with warnings and must be verified via Sprint 3 Dry-Run execution against sampled or full source batches.
- Foreign key cascade validation across ignored tables (e.g., migrating `orders` while ignoring `users`) will be enforced in Sprint 4 when the dependency graph / Relationship Resolver is built.
