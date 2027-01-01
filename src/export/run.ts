/**
 * The export engine: a model query streamed out as CSV or XLSX in bounded memory.
 *
 * - **Rows** are read with keyset pagination (`cursorPaginate`, 100 rows a page), so memory holds
 *   one page and one output chunk whatever the table size, and the read is stable while rows are
 *   added (no row is skipped or repeated the way offset paging would).
 * - **Who may export**: `<resource>.export`, not `view` (see `access.ts`).
 * - **Columns** are only ever exportable ones the caller may read: hidden and secret columns (the
 *   model's `hidden`, `.hidden()`/`.secret()` in the migration, secret-looking names), the tenant
 *   column and every field the actor's field rules hide can't be selected, filtered on (a filter
 *   is a way to learn the values) or written. Asking for one is "unknown column", the same answer
 *   as for a missing one. Default columns the actor may not read are simply left out.
 * - **Rows the caller may see**: the tenant scope (ORM + RLS) and, for an actor, the `view` and
 *   `export` filters (`wherePolicy`) apply to every page. The `view` filter includes the model
 *   policy's `viewScope`, and the policy's `view(user, row)` re-checks each row before it is
 *   written (`policy.ts`); an actor's access without the model's policy is refused.
 * - **Cells** go through the formula guard (`cells.ts`): no exported text can run as a formula.
 * - **Audit**: every export reports one event to `onAudit` (see `audit.ts`), refused ones too.
 *
 * @module
 */
import { runWithTenant } from '@strutvane/framework/database'
import { type Access, accessActor, assertAllowed, columnsFor } from '../access.ts'
import { type AuditHook, type ExportOutcome, emitAudit, exportAuditEvent } from '../audit.ts'
import { type OutputCell, type OutputKind, toOutputCell } from '../cells.ts'
import type { ResolvedModel } from '../config.ts'
import type { CsvDelimiter } from '../csv/parse.ts'
import { csvLine, UTF8_BOM } from '../csv/write.ts'
import { ImportExportError, isImportExportError } from '../errors.ts'
import { type ColumnDescriptor, runtimeModel } from '../model/columns.ts'
import { requirePolicy } from '../policy.ts'
import type { FileFormat } from '../source.ts'
import { XLSX_MAX_ROWS, xlsxStream } from '../xlsx/write.ts'

/** Options for {@link exportRows}. */
export interface ExportOptions {
  readonly model: ResolvedModel
  readonly access: Access
  readonly format: FileFormat
  /** Columns to write, in order (default: the model's `exportColumns`, else every exportable one). */
  readonly columns?: readonly string[]
  /** Equality filters on exportable columns (`{ tier: 'pro' }`). */
  readonly where?: Readonly<Record<string, string | number | boolean | null>>
  /** Heading row: column names (default, re-importable as is) or human labels. */
  readonly headings?: 'columns' | 'labels'
  readonly delimiter?: CsvDelimiter
  /** Start a CSV with a UTF-8 byte-order mark, so Excel on Windows reads accents right (default true). */
  readonly bom?: boolean
  readonly tenantId?: string
  /** Stop with an error past this many rows (default: none for CSV, Excel's limit for XLSX). */
  readonly maxRows?: number
  /** Called once with the number of rows written, when the stream ends. */
  readonly onFinish?: (rows: number) => void
  /** Receives one audit event per export, whatever its outcome (see `audit.ts`). */
  readonly onAudit?: AuditHook
}

/** Rows per page read from the database (the ORM's default maximum). */
const PAGE_SIZE = 100

/** How a column kind is written. */
export function outputKind(column: ColumnDescriptor): OutputKind {
  switch (column.kind) {
    case 'id':
    case 'integer':
    case 'bigInteger':
    case 'foreignId':
    case 'decimal':
    case 'double':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'date':
      return 'date'
    case 'timestamp':
      return 'datetime'
    case 'json':
      return 'json'
    default:
      return 'text'
  }
}

/**
 * Resolve the requested columns, refusing anything that is not exportable **for this caller**
 * (field rules included). The defaults (`exportColumns` in the config, else every exportable
 * column) silently leave out the fields the caller may not read; a column the caller names itself
 * gets `unknown_column`, the same answer as a column that does not exist.
 */
export function exportColumns(
  model: ResolvedModel,
  requested: readonly string[] | undefined,
  access: Access,
): ColumnDescriptor[] {
  const columns = columnsFor(model.columns(), access)
  const names =
    requested ??
    (model.options.exportColumns ?? [...model.columns().exportable.keys()]).filter((name) =>
      columns.exportable.has(name),
    )
  if (names.length === 0)
    throw new ImportExportError('invalid_option', {
      params: { option: 'columns', reason: 'choose at least one column' },
    })
  const seen = new Set<string>()
  return names.map((name) => {
    const column = columns.exportable.get(name)
    // Hidden columns get the same answer as missing ones: no confirmation they exist.
    if (column === undefined)
      throw new ImportExportError('unknown_column', { params: { column: name.slice(0, 100) } })
    if (seen.has(name))
      throw new ImportExportError('duplicate_mapping', { params: { column: name } })
    seen.add(name)
    return column
  })
}

/**
 * Stream an export. Nothing is read before the first chunk is pulled, and stopping early (a client
 * that disconnects) stops the database reads.
 *
 * @example
 * for await (const chunk of exportRows({ model, access: systemAccess(), format: 'csv' })) out.write(chunk)
 */
export function exportRows(options: ExportOptions): AsyncGenerator<Uint8Array, void, undefined> {
  const { model } = options
  const where = Object.entries(options.where ?? {})
  const audit = (outcome: ExportOutcome, columns: readonly string[], rows: number, code?: string) =>
    emitAudit(
      options.onAudit,
      exportAuditEvent({
        access: options.access,
        model: model.key,
        resourceType: model.resourceType,
        format: options.format,
        columns,
        filters: where.map(([name]) => name.slice(0, 100)),
        rows,
        outcome,
        ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
        ...(code === undefined ? {} : { code }),
      }),
    )
  let columns: ColumnDescriptor[]
  try {
    // The policy first: the grants alone carry no row rule (a global table shows every row).
    requirePolicy(options.access, model.model)
    assertAllowed(options.access, 'export')
    columns = exportColumns(model, options.columns, options.access)
    // A filter is a way to learn a column's values: only columns the caller may export and read.
    const filterColumns = columnsFor(model.columns(), options.access)
    for (const [name] of where) {
      if (!filterColumns.exportable.has(name))
        throw new ImportExportError('unknown_column', { params: { column: name.slice(0, 100) } })
    }
  } catch (error) {
    audit(
      'refused',
      (options.columns ?? []).map((name) => name.slice(0, 100)),
      0,
      isImportExportError(error) ? error.code : 'internal_error',
    )
    throw error
  }
  const names = columns.map((column) => column.name)
  const headings = columns.map((column) =>
    toOutputCell(options.headings === 'labels' ? column.label : column.name, 'text'),
  )
  const kinds = columns.map(outputKind)
  const limit =
    options.maxRows ?? (options.format === 'xlsx' ? XLSX_MAX_ROWS - 1 : Number.POSITIVE_INFINITY)
  const Model = runtimeModel(model.model)
  const actor = accessActor(options.access)
  const view = options.access.kind === 'actor' ? options.access.filters.view : undefined
  const exporting = options.access.kind === 'actor' ? options.access.filters.export : undefined
  const checks = options.access.kind === 'actor' ? options.access.policy : undefined
  const viewRow = checks?.checkEachRow === true ? checks.view : undefined
  const scoped = <T>(work: () => Promise<T>): Promise<T> =>
    options.tenantId === undefined ? work() : runWithTenant(options.tenantId, work)

  async function* records(): AsyncGenerator<OutputCell[]> {
    let cursor: string | undefined
    let written = 0
    let outcome: ExportOutcome = 'stopped'
    let code: string | undefined
    try {
      for (;;) {
        const page = await scoped(() => {
          let query = Model.query()
          for (const [name, value] of where) {
            query =
              value === null
                ? query.whereNull(name as never)
                : query.where(name as never, value as never)
          }
          if (actor !== null && view !== undefined) query = query.wherePolicy(view, { actor })
          if (actor !== null && exporting !== undefined)
            query = query.wherePolicy(exporting, { actor })
          return query.cursorPaginate(PAGE_SIZE, cursor)
        })
        for (const record of page.data) {
          // The policy's own `view(user, row)`: a row it refuses is never written, even when its
          // `viewScope` is missing or looser than `view`.
          if (viewRow !== undefined && !(await viewRow(record))) continue
          written++
          if (written > limit)
            throw new ImportExportError('too_many_rows', { params: { max: limit } })
          yield columns.map((column, i) =>
            toOutputCell(Reflect.get(record, column.name) as never, kinds[i] ?? 'text'),
          )
        }
        if (page.nextCursor === null) break
        cursor = page.nextCursor
      }
      outcome = 'completed'
    } catch (error) {
      outcome = 'failed'
      code = isImportExportError(error) ? error.code : 'internal_error'
      throw error
    } finally {
      const rows = Math.min(written, limit)
      options.onFinish?.(rows)
      audit(outcome, names, rows, code)
    }
  }

  if (options.format === 'xlsx')
    return xlsxStream({ sheet: model.key, header: headings, rows: records() })
  return csvStream(headings, records(), options.delimiter ?? ',', options.bom ?? true)
}

async function* csvStream(
  headings: readonly OutputCell[],
  rows: AsyncIterable<readonly OutputCell[]>,
  delimiter: CsvDelimiter,
  bom: boolean,
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoder = new TextEncoder()
  let batch = `${bom ? UTF8_BOM : ''}${csvLine(headings, delimiter)}`
  for await (const row of rows) {
    batch += csvLine(row, delimiter)
    if (batch.length >= 64 * 1024) {
      yield encoder.encode(batch)
      batch = ''
    }
  }
  yield encoder.encode(batch)
}
