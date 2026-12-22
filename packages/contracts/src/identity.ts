export type IdMatchType = 'inserted' | 'matched' | 'preserved';

export interface IdMappingRecord {
  readonly migrationId: string;
  readonly sourceTable: string;
  readonly sourceId: string;
  readonly targetTable: string;
  readonly targetId: string;
  readonly matchType: IdMatchType;
  readonly createdAt: string;
}

export interface IdMappingEntryInput {
  readonly sourceTable: string;
  readonly sourceId: string;
  readonly targetTable: string;
  readonly targetId: string;
  readonly matchType: IdMatchType;
}

export interface IdMappingRegistry {
  init(): Promise<void>;
  close(): Promise<void>;
  registerBatch(
    migrationId: string,
    entries: readonly IdMappingEntryInput[],
  ): Promise<void>;
  lookupBatch(
    migrationId: string,
    sourceTable: string,
    sourceIds: readonly string[],
  ): Promise<Map<string, IdMappingRecord>>;
  lookupOne(
    migrationId: string,
    sourceTable: string,
    sourceId: string,
  ): Promise<IdMappingRecord | null>;
  countByMigration(migrationId: string, sourceTable?: string): Promise<number>;
}

export interface ForeignKeyEdge {
  readonly constraintName: string;
  readonly childTable: string;
  readonly childColumns: readonly string[];
  readonly parentTable: string;
  readonly parentColumns: readonly string[];
  readonly nullable: boolean;
}

export interface DependencyCycle {
  readonly tables: readonly string[];
  readonly edges: readonly ForeignKeyEdge[];
  readonly breakableViaNullableFk: boolean;
  readonly suggestedDeferredEdge?: ForeignKeyEdge;
}

export interface MissingParentReference {
  readonly childTable: string;
  readonly parentTable: string;
  readonly constraintName: string;
}

export interface DependencyGraphResult {
  readonly orderedTables: readonly string[];
  readonly edges: readonly ForeignKeyEdge[];
  readonly selfReferences: readonly ForeignKeyEdge[];
  readonly cycles: readonly DependencyCycle[];
  readonly missingParentTables: readonly MissingParentReference[];
}

export interface PrimaryKeyMappingSpec {
  readonly sourcePkColumns: readonly string[];
  readonly targetPkColumns: readonly string[];
  readonly registerMapping: boolean;
}

export interface ForeignKeyResolutionRule {
  readonly constraintName: string;
  readonly sourceColumn: string;
  readonly targetColumn: string;
  readonly referencedSourceTable: string;
  readonly referencedTargetTable: string;
  readonly nullable: boolean;
}

/**
 * Produces a canonical string key for single or composite primary/foreign key values.
 * Safe for 64-bit BIGINT values, strings, UUIDs, and composite keys.
 */
export function canonicalizeId(values: readonly unknown[]): string {
  if (values.length === 1) {
    const val = values[0];
    if (val === null || val === undefined) {
      return '';
    }
    return String(val);
  }
  return JSON.stringify(values.map((v) => (v === null || v === undefined ? null : String(v))));
}
