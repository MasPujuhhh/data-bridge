import type { RowRecord } from './migration.js';

export type MergeMatchingStrategy =
  | 'primary_key'
  | 'unique_column'
  | 'composite_key'
  | 'custom_rule'
  | 'none';

export type ConflictResolutionPolicy =
  | 'preserve_destination'
  | 'overwrite_with_source'
  | 'update_if_empty'
  | 'custom';

export type MissingRecordPolicy = 'insert' | 'skip';

export interface TableMergePolicy {
  readonly strategy: MergeMatchingStrategy;
  /** Target column name(s) used to match existing destination rows. */
  readonly matchColumns: readonly string[];
  /** Default table-level conflict policy (defaults to `'preserve_destination'`). */
  readonly conflictPolicy?: ConflictResolutionPolicy;
  /** Optional per-column conflict policy overrides (keyed by target column name). */
  readonly columnPolicies?: Readonly<Record<string, ConflictResolutionPolicy>>;
  /** Action when no matching destination record exists (defaults to `'insert'`). */
  readonly missingRecordPolicy?: MissingRecordPolicy;
  /** Optional case-insensitive string normalization for custom_rule matching. */
  readonly caseInsensitiveMatch?: boolean;
  /** Optional trim normalization for custom_rule matching. */
  readonly trimMatchStrings?: boolean;
  /** Fail batch on duplicate source match keys (defaults to `true`). */
  readonly rejectDuplicateSource?: boolean;
}

export interface BatchLookupRequest {
  readonly schema: string;
  readonly table: string;
  /** Target columns to select and return (must include PK + matchColumns + merged columns). */
  readonly selectColumns: readonly string[];
  /** Target columns to match on. */
  readonly matchColumns: readonly string[];
  /** Key value tuples matching `matchColumns` order. */
  readonly keyTuples: readonly (readonly unknown[])[];
}

export interface BatchUpdateItem {
  readonly keyValues: Readonly<Record<string, unknown>>;
  readonly setValues: Readonly<Record<string, unknown>>;
}

export interface BatchUpdateRequest {
  readonly schema: string;
  readonly table: string;
  readonly keyColumns: readonly string[];
  readonly updates: readonly BatchUpdateItem[];
}

export interface BatchUpdateResult {
  readonly rowsUpdated: number;
}

export interface MergeColumnDiff {
  readonly column: string;
  readonly existingValue: unknown;
  readonly incomingValue: unknown;
  readonly resolvedValue: unknown;
  readonly policy: ConflictResolutionPolicy;
}

export interface MergePreviewItem {
  readonly action: 'insert' | 'update' | 'matched_unchanged' | 'skip' | 'error';
  readonly matchKey: string | null;
  readonly existingTargetId?: string;
  readonly incomingRow: RowRecord;
  readonly resolvedRow?: RowRecord;
  readonly columnDiffs?: readonly MergeColumnDiff[];
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface MergePreviewSummary {
  readonly totalSourceRows: number;
  readonly toInsert: number;
  readonly toUpdate: number;
  readonly matchedUnchanged: number;
  readonly toSkip: number;
  readonly duplicateSourceRows: number;
  readonly ambiguousMatches: number;
}

export interface MergePreview {
  readonly table: string;
  readonly summary: MergePreviewSummary;
  readonly items: readonly MergePreviewItem[];
}
