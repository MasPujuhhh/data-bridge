import { MySqlAdapterFactory } from '@databridge/adapter-mysql';
import { PostgresAdapterFactory } from '@databridge/adapter-postgres';
import type {
  AdapterFactory,
  ConnectionTestResult,
  DatabaseAdapter,
  DatabaseConnectionConfig,
  DatabaseEngine,
  NormalizedSchema,
  SchemaInspectionOptions,
} from '@databridge/contracts';
import { ConnectionManager } from '@databridge/core';

export const AGENT_VERSION = '0.1.0';

export interface AgentInfo {
  readonly name: string;
  readonly version: string;
  readonly mode: 'local-standalone';
  readonly supportedEngines: readonly DatabaseEngine[];
}

export class AgentRuntime {
  private readonly connectionManager: ConnectionManager;

  constructor(factories?: readonly AdapterFactory[]) {
    this.connectionManager = new ConnectionManager(
      factories ?? [new PostgresAdapterFactory(), new MySqlAdapterFactory()],
    );
  }

  public getInfo(): AgentInfo {
    return {
      name: '@databridge/agent',
      version: AGENT_VERSION,
      mode: 'local-standalone',
      supportedEngines: this.connectionManager.getSupportedEngines(),
    };
  }

  public testConnection(config: DatabaseConnectionConfig): Promise<ConnectionTestResult> {
    return this.connectionManager.testConnection(config);
  }

  public inspectSchema(
    config: DatabaseConnectionConfig,
    options?: SchemaInspectionOptions,
  ): Promise<NormalizedSchema> {
    return this.connectionManager.inspectSchema(config, options);
  }

  public withConnection<TResult>(
    config: DatabaseConnectionConfig,
    operation: (adapter: DatabaseAdapter) => Promise<TResult>,
  ): Promise<TResult> {
    return this.connectionManager.withConnection(config, operation);
  }
}
