# ADR-006: Control Plane (NestJS API + Next.js Web UI) & Outbound Agent Protocol

## Context

DataBridge follows a Hybrid Architecture:
- **Control Plane (`apps/api` + `apps/web`)**: manages projects, encrypted database connection configs, agent registrations, schema mapping/planning previews, migration run queues, and immutable audit logs.
- **Execution Plane (`apps/agent`)**: runs inside the private network/VPC/localhost alongside target databases and communicates **strictly outbound** over HTTP(S) to `apps/api`, never requiring an inbound database port exposed to the internet.

## Key Security & Architecture Decisions

### 1. Outbound Authenticated Agent Protocol
- `POST /agents/register` generates a high-entropy token (`dbg_<base64url>`) returned **once** to the operator and stored exclusively as a SHA-256 hash (`token_hash`) verified via `crypto.timingSafeEqual`.
- `apps/agent` runs `databridge-agent worker --api-url <url>` reading the token from `DATABRIDGE_AGENT_TOKEN` env var (never CLI plaintext flags), sends heartbeats (`POST /agents/heartbeat`), claims queued tasks atomically (`POST /agents/tasks/claim`), streams batch progress (`POST /agents/tasks/:id/progress`), and posts completed reports (`POST /agents/tasks/:id/complete`).

### 2. Encrypted Credentials & Explicit Execute Approval
- Stored connection passwords are encrypted at rest with **AES-256-GCM** (`CryptoService`) with random 12-byte IVs and authentication tags; API responses always pass through `redactConnectionConfig`.
- `POST /projects/:projectId/migrations` defaults to `mode: 'dry-run'` and rejects `mode: 'execute'` unless `confirmDestructiveExecution: true` is explicitly sent.
- Every sensitive operation writes an immutable `AuditLog` entry without plaintext secrets.

### 3. Prisma Metadata Schema + Zero-Config Dev Store
- `apps/api/prisma/schema.prisma` defines the production PostgreSQL metadata schema strictly for Control Plane metadata (never used as a universal migration engine).
- `MetadataStore` provides a 1-to-1 SQLite WAL implementation for zero-config local execution and deterministic automated tests.
