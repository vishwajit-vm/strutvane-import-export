/**
 * Who is importing or exporting, which rows they may touch, and which fields they may read or set.
 *
 * Every import and export takes an {@link Access}, and there is no default: forgetting it is a
 * type error, not "allow everything". Two kinds exist:
 *
 * - **`systemAccess()`**: trusted server code and the operator's own CLI (`node strut import`),
 *   exactly like a seeder. No row filter and no field rules; the tenant still applies.
 * - **`actorAccess(...)`** / **`accessFromPermissions(...)`**: a signed-in user (an HTTP upload, a
 *   UI screen). The decision mirrors the framework's CRUD routes: an action is allowed when the
 *   PermissionProvider's `can()` says yes or its row filter is not `false`, and the row filters
 *   then narrow every read (exports, upsert lookups, reference checks) and are re-checked after
 *   every write (a created row must match the `create` filter, an updated row the `update`
 *   filter, inside the same transaction). Rows outside the filter are "not found", never
 *   "forbidden" (no enumeration).
 *
 * **The model's policy narrows every actor's access.** The grants above say what the actor may do
 * with imports and exports at all; a role grant carries no row rule on a table without a tenant
 * column. So before any row is read or written, the model's own class policy (`viewAny`,
 * `viewScope`, `view` per row, `create`, `update`, `readableFields`) is applied on top
 * (`withModelPolicy` in `policy.ts`; the service does it for every call, and the engines refuse an
 * actor's access without it). The policy only ever narrows a grant, and a model without a policy
 * gives an actor nothing.
 *
 * **Exporting is its own permission** (`<resource>.export`), not `view`: seeing records one page at
 * a time on a screen is a different right from taking the whole table away in a file. A provider
 * without an `export` rule denies it (deny by default).
 *
 * **Field rules.** A field the actor may not read is never exported, never accepted in an export
 * `where` (a filter is a way to learn the values) and never used as an upsert key (a match is too);
 * asking for one gets the same `unknown_column` / `invalid_upsert_key` answer as a column that does
 * not exist. The readable set comes from `PermissionProvider.filterableFields` (the framework's
 * "readable fields"). When the provider also has `writableFields` (an optional extension, see
 * {@link FieldPermissions}), import targets are limited to those fields the same way.
 *
 * @module
 */
import type { Actor, PermissionProvider, QueryFilter } from '@strutvane/framework/contracts'
import { ImportExportError } from './errors.ts'
import type { ModelColumns } from './model/columns.ts'
import type { PolicyChecks } from './policy.ts'

/** Row filters per action (portable `QueryFilter`s, compiled by the ORM's `wherePolicy`). */
export interface AccessFilters {
  readonly view?: QueryFilter
  /** Rows the actor may export. Applied together with `view`. */
  readonly export?: QueryFilter
  readonly create?: QueryFilter
  readonly update?: QueryFilter
  /**
   * The `view` filter of another resource type, for reference checks on import: a referenced id
   * outside it is "not found", exactly like one that does not exist. When an actor's access has no
   * such function, every reference counts as not found (fail closed).
   */
  readonly referenceView?: (resourceType: string) => QueryFilter | Promise<QueryFilter>
}

/**
 * Which fields of the resource the actor may read and write. `undefined` means "no field rules":
 * every exportable / importable column (the model's own rules still apply).
 */
export interface FieldRules {
  /** Fields the actor may read: export columns, export `where` keys and upsert keys. */
  readonly read?: ReadonlySet<string>
  /** Fields the actor may set: import mapping targets. */
  readonly write?: ReadonlySet<string>
}

/** The caller of an import or export. */
export type Access =
  | { readonly kind: 'system'; readonly actorId?: string }
  | {
      readonly kind: 'actor'
      readonly actor: Actor
      /** What the caller may do at all. */
      readonly can: { readonly import: boolean; readonly update: boolean; readonly export: boolean }
      readonly filters: AccessFilters
      readonly fields: FieldRules
      /**
       * The model's policy decisions per row, set by `withModelPolicy()` (which also folds the
       * policy's row scope and readable fields into `filters` and `fields`). Absent until then,
       * and the engines refuse an access without it.
       */
      readonly policy?: PolicyChecks
    }

/**
 * Trusted code: the CLI, a scheduled job, a seeder.
 *
 * @example
 * await runImport({ …, access: systemAccess() })
 */
export function systemAccess(actorId?: string): Access {
  return actorId === undefined ? { kind: 'system' } : { kind: 'system', actorId }
}

/**
 * A signed-in user with explicit rights, filters and field rules (when the app decides them itself).
 * The model's policy still applies on top (see the module notes).
 *
 * @example
 * actorAccess(actor, { import: true, update: false, export: true }, { view: ownRows }, { read: new Set(['name']) })
 */
export function actorAccess(
  actor: Actor,
  can: { readonly import: boolean; readonly update: boolean; readonly export: boolean },
  filters: AccessFilters = {},
  fields: FieldRules = {},
): Access {
  return { kind: 'actor', actor, can, filters, fields }
}

const FALSE: QueryFilter = { op: 'false' }

/**
 * An optional extension of the framework's `PermissionProvider`: the fields of a resource the
 * actor may write. `@strutvane/auth` policies know them (`Policy.writableFields`); a provider that
 * exposes them here limits import targets too.
 */
export interface FieldPermissions {
  writableFields?(actor: Actor | null, resourceType: string): Promise<ReadonlySet<string>>
}

/**
 * Build an actor's access from the app's PermissionProvider (`@strutvane/auth`), for the
 * permissions `<resourceType>.view`, `.export`, `.create` and `.update`, the readable (and, when
 * the provider has them, writable) fields, and the `view` filter of referenced resource types.
 * The model's policy is applied on top by the service (see the module notes).
 *
 * @example
 * const access = await accessFromPermissions(permissions, actor, 'contact')
 */
export async function accessFromPermissions(
  permissions: PermissionProvider & FieldPermissions,
  actor: Actor | null,
  resourceType: string,
): Promise<Access> {
  if (actor === null) throw new ImportExportError('import_export_forbidden', { status: 401 })
  const decide = async (
    type: string,
    action: 'view' | 'export' | 'create' | 'update',
  ): Promise<{ allowed: boolean; filter: QueryFilter }> => {
    const permission = `${type}.${action}` as const
    const decision = await permissions.can(actor, permission, { type })
    const filter = await permissions.filterFor(actor, permission, type)
    // Same rule as the CRUD routes: allowed when can() says yes or the filter leaves some rows.
    const allowed = decision.allowed === true || filter.op !== 'false'
    return { allowed, filter: allowed ? filter : FALSE }
  }
  const [view, exporting, create, update, read, write] = await Promise.all([
    decide(resourceType, 'view'),
    decide(resourceType, 'export'),
    decide(resourceType, 'create'),
    decide(resourceType, 'update'),
    permissions.filterableFields?.(actor, resourceType),
    permissions.writableFields?.(actor, resourceType),
  ])
  // Reference checks ask for the referenced type's view filter once per type and import.
  const referenceViews = new Map<string, Promise<QueryFilter>>()
  const referenceView = (type: string): Promise<QueryFilter> => {
    let filter = referenceViews.get(type)
    if (filter === undefined) {
      filter = decide(type, 'view').then((d) => d.filter)
      referenceViews.set(type, filter)
    }
    return filter
  }
  return {
    kind: 'actor',
    actor,
    can: {
      import: create.allowed || update.allowed,
      update: update.allowed,
      // Exporting needs both: the export right, and rows the actor may see at all.
      export: exporting.allowed && view.allowed,
    },
    filters: {
      view: view.filter,
      export: exporting.filter,
      create: create.filter,
      update: update.filter,
      referenceView,
    },
    fields: {
      ...(read === undefined ? {} : { read }),
      ...(write === undefined ? {} : { write }),
    },
  }
}

/** The actor id recorded on jobs (`undefined` for anonymous system work). */
export function accessActorId(access: Access): string | undefined {
  return access.kind === 'actor' ? access.actor.id : access.actorId
}

/** The actor, for `wherePolicy`, or `null` for system access. */
export function accessActor(access: Access): Actor | null {
  return access.kind === 'actor' ? access.actor : null
}

/** Throw unless the caller may do `action` at all. */
export function assertAllowed(access: Access, action: 'import' | 'export'): void {
  if (access.kind === 'system') return
  if (!access.can[action]) throw new ImportExportError('import_export_forbidden')
}

/** May the caller read `field` (for exports, export filters and match keys)? */
export function mayRead(access: Access, field: string): boolean {
  return (
    access.kind === 'system' || access.fields.read === undefined || access.fields.read.has(field)
  )
}

/**
 * The model's columns as this caller sees them: exportable columns limited to the fields it may
 * read, importable columns to the fields it may write (when write rules exist). A column outside
 * them then gets exactly the answer a missing column gets, so field rules can't be probed.
 *
 * @example
 * columnsFor(definition.columns(), access).exportable.has('salary') // false for most actors
 */
export function columnsFor(columns: ModelColumns, access: Access): ModelColumns {
  if (access.kind === 'system') return columns
  const { read, write } = access.fields
  if (read === undefined && write === undefined) return columns
  const keep = <V>(map: ReadonlyMap<string, V>, allowed: ReadonlySet<string> | undefined) =>
    allowed === undefined ? map : new Map([...map].filter(([name]) => allowed.has(name)))
  return {
    ...columns,
    exportable: keep(columns.exportable, read),
    importable: keep(columns.importable, write),
  }
}
