import {
  DataBridgeError,
  UnsupportedEngineError,
  sanitizeErrorMessage,
  type AdapterFactory,
  type ConnectionTestResult,
  type DatabaseAdapter,
  type DatabaseConnectionConfig,
  type DatabaseEngine,
  type NormalizedSchema,
  type SchemaInspectionOptions,
} from '@databridge/contracts';
import { validateConnectionConfig } from './validation.js';

export class ConnectionManager {
  private readonly factories = new Map<DatabaseEngine, AdapterFactory>();

  constructor(factories: readonly AdapterFactory[] = []) {
    for (const factory of factories) {
      this.registerFactory(factory);
    }
  }

  public registerFactory(factory: AdapterFactory): void {
    for (const engine of factory.supportedEngines) {
      this.factories.set(engine, factory);
    }
  }

  public getSupportedEngines(): DatabaseEngine[] {
    return Array.from(this.factories.keys());
  }

  public createAdapter(config: DatabaseConnectionConfig): DatabaseAdapter {
    validateConnectionConfig(config);
    const factory = this.factories.get(config.engine);
    if (!factory) {
      throw new UnsupportedEngineError(config.engine);
    }
    return factory.create(config);
  }

  public async withConnection<TResult>(
    config: DatabaseConnectionConfig,
    operation: (adapter: DatabaseAdapter) => Promise<TResult>,
  ): Promise<TResult> {
    const adapter = this.createAdapter(config);
    let hasPrimaryError = false;

    try {
      await adapter.connect();
      return await operation(adapter);
    } catch (error) {
      hasPrimaryError = true;
      throw error;
    } finally {
      try {
        await adapter.disconnect();
      } catch (disconnectError) {
        if (!hasPrimaryError) {
          throw disconnectError;
        }
      }
    }
  }

  public async testConnection(config: DatabaseConnectionConfig): Promise<ConnectionTestResult> {
    const startedAt = performance.now();
    try {
      return await this.withConnection(config, (adapter) => adapter.testConnection());
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt);
      const code = error instanceof DataBridgeError ? error.code : 'CONNECTION_ERROR';
      const rawMessage = error instanceof Error ? error.message : String(error);

      return {
        ok: false,
        engine: config.engine,
        latencyMs,
        error: {
          code,
          message: sanitizeErrorMessage(rawMessage, [config.password]),
        },
      };
    }
  }

  public async inspectSchema(
    config: DatabaseConnectionConfig,
    options?: SchemaInspectionOptions,
  ): Promise<NormalizedSchema> {
    return this.withConnection(config, (adapter) => adapter.inspectSchema(options));
  }
}
