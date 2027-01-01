/**
 * `@strutvane/import-export`: CSV and Excel (XLSX) imports and exports for Strutvane models, with a
 * dry run, per-row reports, resumable jobs, upserts, and the caller's permissions and the model's
 * own policy applied to rows, fields and references.
 *
 * @example
 * import { accessFromPermissions, createImportExport } from '@strutvane/import-export'
 * const access = await accessFromPermissions(permissions, actor, 'contact')
 * const job = await service.export({ model: 'contacts', format: 'csv', access })
 *
 * @module
 */
export type {
  Access,
  AccessFilters,
  FieldPermissions,
  FieldRules,
} from './access.ts'
export {
  accessActor,
  accessActorId,
  accessFromPermissions,
  actorAccess,
  assertAllowed,
  columnsFor,
  mayRead,
  systemAccess,
} from './access.ts'
export type {
  AuditHook,
  ExportAuditEvent,
  ExportAuditFacts,
  ExportOutcome,
} from './audit.ts'
export { auditToLogger, exportAuditEvent } from './audit.ts'
export type { CellValue, OutputCell, OutputKind } from './cells.ts'
export { neutralizeFormula, toOutputCell, unescapeFormulaPrefix } from './cells.ts'
export type {
  ImportableModel,
  ImportableOptions,
  ImportExportConfig,
  ResolvedConfig,
  ResolvedModel,
  RowSchema,
} from './config.ts'
export { defineImportExport, importable } from './config.ts'
export type { ImportExportErrorCode } from './errors.ts'
export { ImportExportError, isImportExportError } from './errors.ts'
export type { ExportOptions } from './export/run.ts'
export { exportColumns, exportRows } from './export/run.ts'
export type { ColumnMapping, ResolvedMapping } from './import/mapping.ts'
export { autoMap, resolveMapping } from './import/mapping.ts'
export type {
  ChunkProgress,
  ImportOptions,
  ImportResult,
  OnRowError,
  RowFailure,
} from './import/run.ts'
export { runImport } from './import/run.ts'
export type { ImportLimits } from './limits.ts'
export { DEFAULT_LIMITS } from './limits.ts'
export {
  defaultMessages,
  IMPORT_EXPORT_ERRORS,
  IMPORT_EXPORT_MESSAGES_EN,
  registerImportExportErrors,
} from './messages.ts'
export { MIGRATION_NAME, migrationSource, TABLES } from './migration.ts'
export type { ColumnDescriptor, ModelColumns, ModelLike } from './model/columns.ts'
export { describeColumns } from './model/columns.ts'
export type { ModelPolicies, PolicyChecks } from './policy.ts'
export { withModelPolicy } from './policy.ts'
export type {
  CallContext,
  ExportRequest,
  ImportExportService,
  ImportExportServiceOptions,
  Inspection,
  RunOptions,
  UploadInput,
} from './service.ts'
export { CONTENT_TYPES, createImportExport } from './service.ts'
export type { ByteSource, FileFormat } from './source.ts'
