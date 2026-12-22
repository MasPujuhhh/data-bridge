import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { TransformationError } from '@databridge/contracts';

const DEFAULT_UUID_V5_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'; // RFC 4122 DNS namespace
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

let cuidCounter = randomBytes(4).readUInt32BE(0);
const hostFingerprint = createHash('sha256')
  .update(`${process.pid}-${randomBytes(16).toString('hex')}`)
  .digest('hex')
  .slice(0, 12);

/**
 * Generates a cryptographically strong RFC 4122 v4 UUID.
 */
export function generateUuidV4(): string {
  return randomUUID();
}

/**
 * Generates a deterministic RFC 4122 v5 UUID from a namespace UUID and input name.
 */
export function generateUuidV5(name: string, namespace: string = DEFAULT_UUID_V5_NAMESPACE): string {
  if (!UUID_REGEX.test(namespace)) {
    throw new TransformationError(`Invalid UUID v5 namespace: "${namespace}".`);
  }
  const nsBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(nsBytes).update(name, 'utf8').digest();

  // Set version 5 (0101) and variant RFC 4122 (10xx)
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;

  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Generates a collision-resistant, lowercase alphanumeric CUID2 identifier
 * starting with a letter `[a-z]` (default length: 24 characters).
 */
export function generateCuid2(length: number = 24): string {
  if (!Number.isInteger(length) || length < 16 || length > 64) {
    throw new TransformationError(`CUID2 length must be an integer between 16 and 64 (received ${String(length)}).`);
  }

  cuidCounter = (cuidCounter + 1) >>> 0;
  const firstLetter = LETTERS[randomBytes(1)[0]! % LETTERS.length]!;
  const entropy = randomBytes(16).toString('hex');
  const timePart = Date.now().toString(36);
  const counterPart = cuidCounter.toString(36);

  const digestHex = createHash('sha256')
    .update(`${timePart}-${counterPart}-${hostFingerprint}-${entropy}`)
    .digest('hex');

  // Convert 256-bit digest into base36 string for compact alphanumeric CUID2 body
  const base36Body = BigInt(`0x${digestHex}`).toString(36).padStart(length, '0');
  return `${firstLetter}${base36Body.slice(0, length - 1)}`;
}

export function isValidUuidString(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}
