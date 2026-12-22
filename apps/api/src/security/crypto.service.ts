import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';

export const ENCRYPTION_KEY_TOKEN = 'DATABRIDGE_ENCRYPTION_KEY';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const DEV_FALLBACK_KEY = 'databridge-local-dev-key-do-not-use-in-production';

/**
 * Authenticated AES-256-GCM encryption for stored database credentials and
 * SHA-256 hashing for outbound agent API tokens.
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(@Optional() @Inject(ENCRYPTION_KEY_TOKEN) secretKey?: string) {
    const rawKey = secretKey ?? process.env.DATABRIDGE_ENCRYPTION_KEY ?? DEV_FALLBACK_KEY;
    if (
      process.env.NODE_ENV === 'production' &&
      (!process.env.DATABRIDGE_ENCRYPTION_KEY || rawKey === DEV_FALLBACK_KEY)
    ) {
      throw new Error(
        'DATABRIDGE_ENCRYPTION_KEY must be explicitly configured in production.',
      );
    }
    this.key = createHash('sha256').update(rawKey, 'utf8').digest();
  }

  public encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  public decrypt(ciphertext: string): string {
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error('Invalid encrypted payload format.');
    }
    const iv = Buffer.from(parts[1]!, 'base64');
    const authTag = Buffer.from(parts[2]!, 'base64');
    const data = Buffer.from(parts[3]!, 'base64');

    const decipher = createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  }

  public generateAgentToken(): string {
    return `dbg_${randomBytes(32).toString('base64url')}`;
  }

  public hashToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  public verifyToken(token: string, expectedHash: string): boolean {
    const actualBuf = Buffer.from(this.hashToken(token), 'hex');
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(actualBuf, expectedBuf);
  }
}
