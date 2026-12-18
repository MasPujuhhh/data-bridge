import { describe, expect, it } from 'vitest';
import {
  ConfigurationError,
  ConnectionError,
  redactConnectionConfig,
  sanitizeErrorMessage,
  type DatabaseConnectionConfig,
} from './index.js';

describe('@databridge/contracts', () => {
  it('redacts password and TLS CA certificate from connection config', () => {
    const config: DatabaseConnectionConfig = {
      engine: 'postgres',
      host: 'db.internal',
      port: 5432,
      database: 'prod',
      username: 'migrator',
      password: 'super-secret-password',
      ssl: { rejectUnauthorized: true, ca: '-----BEGIN CERTIFICATE-----\nSECRET' },
    };

    const redacted = redactConnectionConfig(config);
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.ssl).toEqual({ rejectUnauthorized: true, hasCa: true });
    expect(JSON.stringify(redacted)).not.toContain('super-secret-password');
    expect(JSON.stringify(redacted)).not.toContain('BEGIN CERTIFICATE');
  });

  it('sanitizes explicit secrets and URI-embedded passwords from error messages', () => {
    const raw =
      'Connection failed for postgres://admin:p@ss123@10.0.0.1:5432/app with secret mySecretPass!';
    const sanitized = sanitizeErrorMessage(raw, ['mySecretPass!']);

    expect(sanitized).not.toContain('mySecretPass!');
    expect(sanitized).not.toContain('p@ss123');
    expect(sanitized).toContain('postgres://admin:[REDACTED]@10.0.0.1:5432/app');
  });

  it('sets typed error codes and causes', () => {
    const cause = new Error('ECONNREFUSED');
    const connErr = new ConnectionError('cannot connect', { cause });
    expect(connErr.code).toBe('CONNECTION_ERROR');
    expect(connErr.name).toBe('ConnectionError');
    expect(connErr.cause).toBe(cause);

    const cfgErr = new ConfigurationError('bad port');
    expect(cfgErr.code).toBe('CONFIGURATION_ERROR');
  });
});
