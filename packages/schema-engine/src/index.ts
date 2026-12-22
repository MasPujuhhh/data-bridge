export {
  checkTypeCompatibility,
  findMissingEnumValues,
  isLengthTruncated,
} from './type-compatibility.js';
export { generateDefaultMapping, type AutoMappingOptions } from './auto-mapper.js';
export { diffSchemas, indexTables, qualifiedTableName } from './schema-diff.js';
export { previewSchemaMapping } from './mapping-preview.js';
export { generateTargetDdl, type GenerateDdlOptions } from './ddl-generator.js';
