# DataBridge

Hybrid database migration and data merging platform built for complex schema transitions, primary key transformations (`SERIAL` → `UUID`/`CUID2`), automatic foreign key resolution, merge conflict handling, dry-run validation, and crash-safe resume.

## Architecture

DataBridge uses a **Hybrid Architecture**:

- **Control Plane** (`apps/api` NestJS + `apps/web` Next.js): manages projects, encrypted database connection metadata (AES-256-GCM), agent registration, schema mapping previews, migration planning, run history, and audit logs.
- **Execution Plane** (`apps/agent` Local Agent): runs inside localhost/VPN/private networks alongside databases, communicates strictly **outbound** to `apps/api` via authenticated Bearer tokens, executes native-driver (`pg`, `mysql2`) schema inspections and bounded batch migrations, and stores large ID mappings & checkpoints durably on disk (`node:sqlite` WAL mode).

## Monorepo Structure

```text
databridge/
├── apps/
│   ├── api/                    # NestJS Control Plane API + Prisma metadata schema
│   ├── web/                    # Next.js + Tailwind CSS Control Plane Workbench
│   └── agent/                  # Outbound Execution Agent CLI & Worker
├── packages/
│   ├── contracts/              # Shared TypeScript contracts, normalized schema, errors
│   ├── core/                   # ConnectionManager, MigrationExecutor, SQLite ID Registry & CheckpointStore
│   ├── adapters/
│   │   ├── postgres/           # Native pg adapter (pg_catalog introspection, keyset batch I/O)
│   │   └── mysql/              # Native mysql2 adapter (MySQL 8 / MariaDB introspection & batch I/O)
│   ├── schema-engine/          # Auto-mapper, type compatibility matrix, schema diff & preview
│   ├── transformers/           # Modular transformation registry (UUID v4/v5, CUID2, safe custom expressions)
│   ├── merge-engine/           # Matching strategies, duplicate/ambiguity guards, conflict resolution
│   ├── migration-planner/      # Kahn's topological FK graph, Tarjan cycle detection, plan builder
│   └── validators/             # Post-migration validation (counts, orphan FKs, duplicates, NULLs) & reports
├── infrastructure/
│   └── docker-compose.yml      # Metadata PostgreSQL + test PostgreSQL, MySQL, Redis
├── docs/architecture/          # ADRs 001–006
└── tests/integration/          # Live PostgreSQL & MySQL container integration suite
```

## Quick Start

### 1. Install & Build
```bash
pnpm install
pnpm -r run build
pnpm -r run typecheck
pnpm -r --workspace-concurrency=1 run test
```

### 2. Run Control Plane API (`http://localhost:4000`)
```bash
pnpm --filter @databridge/api start
```

### 3. Run Control Plane Web UI (`http://localhost:3000`)
```bash
pnpm --filter @databridge/web dev
```

### 4. Register & Start Local Execution Agent (Outbound)
Register an agent in the Web UI (`Projects & Local Agents` tab) or via `POST /agents/register`, then run:
```bash
# PowerShell
$env:DATABRIDGE_AGENT_TOKEN="dbg_..."
pnpm --filter @databridge/agent start worker --api-url http://localhost:4000
```

### 5. Run Live PostgreSQL & MySQL Integration Tests
```bash
docker compose -f infrastructure/docker-compose.yml up -d
# PowerShell
$env:RUN_INTEGRATION_TESTS="true"
pnpm run test:integration
```
