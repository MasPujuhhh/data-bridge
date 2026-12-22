import type { TableMergePolicy } from './merge.js';
import type { NormalizedDataType } from './schema.js';

export type TransformationType =
  | 'identity'
  | 'generate_uuid'
  | 'generate_cuid'
  | 'string_to_uuid'
  | 'uuid_to_cuid'
  | 'int_to_uuid'
  | 'mapping'
  | 'rename_column'
  | 'date_format'
  | 'null_to_default'
  | 'custom_expression';

export interface TransformationSpec {
  readonly type: TransformationType;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface ColumnMappingRule {
  /**
   * Source column names feeding this target column:
   * - `[]` for generated or default-only columns
   * - `[col]` for 1:1, rename, or 1:N mappings
   * - `[colA, colB, ...]` for N:1 mappings (requires combining transformation)
   */
  readonly sourceColumns: readonly string[];
  readonly targetColumn: string;
  readonly ignore?: boolean;
  readonly defaultValue?: unknown;
  readonly transformation?: TransformationSpec;
}

export interface TableMappingRule {
  readonly sourceSchema: string;
  readonly sourceTable: string;
  readonly targetSchema: string;
  readonly targetTable: string;
  readonly ignore?: boolean;
  readonly ignoredSourceColumns?: readonly string[];
  readonly mergePolicy?: TableMergePolicy;
  readonly columnMappings: readonly ColumnMappingRule[];
}

export interface SchemaMappingConfig {
  readonly tables: readonly TableMappingRule[];
  /** Optional list of source tables to ignore (unqualified `table` or `schema.table`). */
  readonly ignoredSourceTables?: readonly string[];
}

export type TypeCompatibilityStatus =
  | 'compatible'
  | 'widening'
  | 'lossy'
  | 'requires_transform'
  | 'incompatible';

export interface TypeCompatibilityResult {
  readonly status: TypeCompatibilityStatus;
  readonly sourceType: NormalizedDataType;
  readonly targetType: NormalizedDataType;
  readonly reason: string;
  readonly recommendedTransforms?: readonly TransformationType[];
  readonly warnings: readonly string[];
}

export type MappingIssueSeverity = 'error' | 'warning' | 'info';

export interface MappingIssue {
  readonly severity: MappingIssueSeverity;
  readonly code: string;
  readonly table?: string;
  readonly column?: string;
  readonly message: string;
}

export interface ColumnDiff {
  readonly sourceColumns: readonly string[];
  readonly targetColumn: string;
  readonly compatibility: TypeCompatibilityResult;
  readonly nullableChanged: boolean;
  readonly lengthTruncated: boolean;
  readonly enumValuesMissingInTarget: readonly string[];
}

export interface TableDiff {
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly sourceOnlyColumns: readonly string[];
  readonly targetOnlyColumns: readonly string[];
  readonly columnDiffs: readonly ColumnDiff[];
  readonly primaryKeyChanged: boolean;
  readonly sourcePrimaryKey: readonly string[];
  readonly targetPrimaryKey: readonly string[];
}

export interface SchemaDiff {
  readonly sourceOnlyTables: readonly string[];
  readonly targetOnlyTables: readonly string[];
  readonly matchedTables: readonly TableDiff[];
}

export type ColumnMappingKind =
  | 'one_to_one'
  | 'rename'
  | 'many_to_one'
  | 'one_to_many'
  | 'generated'
  | 'default_only';

export interface ColumnMappingPreview {
  readonly sourceColumns: readonly string[];
  readonly targetColumn: string;
  readonly kind: ColumnMappingKind;
  readonly transformation: TransformationSpec;
  readonly compatibility: TypeCompatibilityResult;
  readonly issues: readonly MappingIssue[];
}

export interface TableMappingPreview {
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly ignored: boolean;
  readonly primaryKeyTransformationRequired: boolean;
  readonly columns: readonly ColumnMappingPreview[];
  readonly unmappedSourceColumns: readonly string[];
  readonly unmappedTargetColumns: readonly string[];
}

export interface MappingPreviewSummary {
  readonly totalSourceTables: number;
  readonly mappedTables: number;
  readonly ignoredTables: number;
  readonly totalMappedColumns: number;
  readonly errors: number;
  readonly warnings: number;
}

export interface MappingPreview {
  readonly valid: boolean;
  readonly summary: MappingPreviewSummary;
  readonly tablePreviews: readonly TableMappingPreview[];
  readonly issues: readonly MappingIssue[];
  readonly diff: SchemaDiff;
}
