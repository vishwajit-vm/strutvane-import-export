/**
 * Audit records for exports. Taking a table away in a file is the kind of action an audit log
 * exists for, so every export reports one event, whatever its outcome: `completed`, `failed`
 * (with the error code), `stopped` (the reader went away) or `refused` (not allowed, or a column it
 * may not name).
 *
 * The event is the framework's `AuditEvent` (`@strutvane/framework/contracts`) plus the export's
 * shape: which columns, which filter **keys** (never the values: they can be personal data), the
 * format and the row count. {@link auditToLogger} writes it through the framework logger, which is
 * what the service does when the app gives no hook of its own.
 *
 * @module
 */
import type { AuditEvent, Logger } from '@strutvane/framework/contracts'
import { uuidv7 } from '@strutvane/framework/core'
import { type Access, accessActor } from './access.ts'

/** How an export ended. */
export type ExportOutcome = 'completed' | 'failed' | 'stopped' | 'refused'

/** One export, as the audit log records it. */
export interface ExportAuditEvent extends AuditEvent {
  readonly action: 'import_export.export'
  readonly outcome: ExportOutcome
  /** The model key in `config/import-export.ts`. */
  readonly model: string
  readonly format: string
  /** The columns written (or asked for, when refused). */
  readonly columns: readonly string[]
  /** The names of the `where` filters (never their values). */
  readonly filters: readonly string[]
  /** Data rows written. */
  readonly rows: number
}

/** A function that receives audit events. It must not throw; errors are ignored. */
export type AuditHook = (event: ExportAuditEvent) => void

/** The facts of one export, for {@link exportAuditEvent}. */
export interface ExportAuditFacts {
  readonly access: Access
  readonly model: string
  readonly resourceType: string
  readonly format: string
  readonly columns: readonly string[]
  readonly filters: readonly string[]
  readonly rows: number
  readonly outcome: ExportOutcome
  readonly tenantId?: string
  /** The error code, for `failed` and `refused`. */
  readonly code?: string
  readonly now?: () => Date
}

/**
 * Build the audit event of one export.
 *
 * @example
 * exportAuditEvent({ access, model: 'contacts', resourceType: 'contact', format: 'csv', columns, filters: [], rows: 10, outcome: 'completed' })
 */
export function exportAuditEvent(facts: ExportAuditFacts): ExportAuditEvent {
  const actor = accessActor(facts.access)
  const systemId = facts.access.kind === 'system' ? facts.access.actorId : undefined
  return {
    id: uuidv7(),
    occurredAt: (facts.now?.() ?? new Date()).toISOString(),
    actor:
      actor !== null
        ? { id: actor.id, type: actor.type }
        : systemId !== undefined
          ? { id: systemId, type: 'system' }
          : null,
    ...(facts.tenantId === undefined ? {} : { tenantId: facts.tenantId }),
    action: 'import_export.export',
    resource: { type: facts.resourceType },
    ...(facts.code === undefined ? {} : { reason: facts.code }),
    outcome: facts.outcome,
    model: facts.model,
    format: facts.format,
    columns: [...facts.columns],
    filters: [...facts.filters],
    rows: facts.rows,
  }
}

/** Call an audit hook, ignoring its errors (auditing must not break the export it records). */
export function emitAudit(hook: AuditHook | undefined, event: ExportAuditEvent): void {
  if (hook === undefined) return
  try {
    hook(event)
  } catch {
    // An audit sink that fails is the sink's problem; the export result stays correct.
  }
}

/**
 * The default audit hook: one `info` record per export (`warn` when refused or failed), written
 * through the framework logger with `audit: true`.
 *
 * @example
 * createImportExport({ config, storage, onAudit: auditToLogger(logger) })
 */
export function auditToLogger(logger: Logger): AuditHook {
  const log = logger.child({ module: 'import-export', audit: true })
  return (event) => {
    const fields = { ...event }
    if (event.outcome === 'completed' || event.outcome === 'stopped')
      log.info('export audited', fields)
    else log.warn('export audited', fields)
  }
}
