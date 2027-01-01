/**
 * The model's own **class policy** (`app/policies/<model>.policy.ts`, or one registered with the
 * framework's `PolicyRegistry`), applied on top of the PermissionProvider's grants.
 *
 * Why both: the grants (`<resource>.export`, `.create`, …) say what an actor may do with the
 * import/export feature at all, but a role grant carries no row rule on a table without a tenant
 * column. The rows an actor may see are what the model's policy says, the same rule the model's
 * CRUD API applies (`ResourceController`). So an import or export for an actor needs **both**: the
 * grant stays necessary, and the policy then narrows it. Nothing here ever widens a grant.
 *
 * What the policy decides (framework semantics, deny by default):
 * - **`viewAny(user)`** must allow an export, as for a list (`before()` decides first);
 * - **`viewScope(user)`** (the SQL form of `view`) is ANDed into every exported page and into the
 *   upsert lookup of an import (a row the actor can't see is "not found");
 * - **`view(user, row)`** re-checks every exported row, so no row the policy refuses is ever
 *   written to a file, even when `viewScope` is missing or looser; an upsert never matches a row
 *   it refuses (that row is "not found");
 * - **`readableFields(user)`** limits export columns, export filters and upsert keys, like the
 *   provider's readable fields (both apply);
 * - **`create(user)`** must allow each created row, and **`update(user, row)`** each updated row;
 *   after the write, inside its transaction, the stored row is read again and must still pass
 *   `view` (and `update`, for an update), else the row is rolled back: an import can't put a row
 *   where the actor can't reach it (another branch, another owner), as the CRUD API's
 *   `assertStillReachable`;
 * - a **referenced** row must pass the referenced model's policy `view` too, when that model is
 *   registered in `config/import-export.ts` (its class is known there).
 *
 * A model **without a policy** gives an actor nothing: no export, no import (the framework's deny
 * by default, as a resource controller without a policy). System access (`systemAccess()`, the CLI)
 * is trusted code and is not asked.
 *
 * Why the list-scope rules are re-stated here instead of imported: the framework applies the same
 * rules in `listScope` / `readableFieldsFor`, but doesn't export them (framework#42). Search and
 * dashboards carry the same few lines for the same reason. They fail closed in the same places: a
 * malformed `viewScope()` or `readableFields()` answer is an error, never "every row".
 *
 * @module
 */
import { type AuthUser, allows, app, type Policy, PolicyRegistryToken } from '@strutvane/framework'
import type { QueryFilter } from '@strutvane/framework/contracts'
import type { Access } from './access.ts'
import { ImportExportError } from './errors.ts'
import type { ModelLike } from './model/columns.ts'

/**
 * Where a model's policy comes from. The framework's `PolicyRegistry` satisfies it (explicit
 * registrations, then the file discovered in `app/policies`).
 *
 * @example
 * const policies: ModelPolicies = app().container.make(PolicyRegistryToken)
 */
export interface ModelPolicies {
  discover(model: { readonly name: string }): Promise<Policy<unknown> | undefined>
}

/**
 * The per-row decisions of the model's policy for one actor, kept on an actor's {@link Access}
 * once {@link withModelPolicy} applied the policy (the row filters and fields are folded into the
 * access itself).
 */
export interface PolicyChecks {
  /** The model the policy was applied for: an access is never reused for another model. */
  readonly model: ModelLike
  /** `view(user, row)`, with the framework gate's semantics (`before()` first). */
  readonly view: (row: object) => Promise<boolean>
  /**
   * Whether an export must ask {@link PolicyChecks.view} for each row: `false` only when
   * `before()` already decided `view` for every row (its answer is then in the row filter).
   */
  readonly checkEachRow: boolean
  /** `create(user)`: may the actor create rows at all? */
  readonly create: boolean
  /** `update(user, row)` for each row an import would update. */
  readonly update: (row: object) => Promise<boolean>
  /**
   * `view(user, row)` of another model's policy (a referenced row on import). A model without a
   * policy allows no row.
   */
  readonly relatedView: (model: ModelLike, row: object) => Promise<boolean>
}

const TRUE: QueryFilter = Object.freeze({ op: 'true' })
const FALSE: QueryFilter = Object.freeze({ op: 'false' })

/** Checks that refuse everything: a model without a policy, for an actor. */
function denyAll(model: ModelLike): PolicyChecks {
  const no = async (): Promise<boolean> => false
  return { model, view: no, checkEachRow: true, create: false, update: no, relatedView: no }
}

/**
 * Apply the model's class policy to an actor's access (see the module notes). System access is
 * returned as it is. An access that already carries the policy of this model is returned as it
 * is; one that carries another model's is refused (`policy_required`), because its row filters
 * belong to that other model.
 *
 * `policies` defaults to the running app's `PolicyRegistry`; without either, an actor's access is
 * refused (`policy_required`), never let through unchecked.
 *
 * @example
 * const access = await withModelPolicy(await accessFromPermissions(permissions, ctx.user, 'patient'), Patient)
 */
export async function withModelPolicy(
  access: Access,
  model: ModelLike,
  policies?: ModelPolicies,
): Promise<Access> {
  if (access.kind === 'system') return access
  if (access.policy !== undefined) {
    if (access.policy.model === model) return access
    throw new ImportExportError('policy_required', { params: { model: model.name } })
  }
  const source = policies ?? appPolicies()
  if (source === undefined)
    throw new ImportExportError('policy_required', { params: { model: model.name } })
  const policy = await source.discover(model)
  if (policy === undefined) {
    return {
      ...access,
      can: { import: false, update: false, export: false },
      filters: { ...access.filters, view: FALSE, export: FALSE, create: FALSE, update: FALSE },
      policy: denyAll(model),
    }
  }
  const user: AuthUser = access.actor
  const early = policy.before?.(user, 'view')
  const [viewAny, scope, readable, create] = await Promise.all([
    allows(policy, 'viewAny', user),
    scopeFilter(policy, user, early, model.name),
    readableFields(policy, user, early, model.name),
    allows(policy, 'create', user),
  ])
  const updateEarly = policy.before?.(user, 'update')
  const mayUpdate =
    updateEarly === true || (updateEarly === undefined && typeof policy.update === 'function')
  const read = access.fields.read
  /** Other models' policies (referenced rows), asked once per model and access. */
  const related = new Map<ModelLike, Promise<Policy<unknown> | undefined>>()
  const relatedView = async (target: ModelLike, row: object): Promise<boolean> => {
    let found = related.get(target)
    if (found === undefined) {
      found = source.discover(target)
      related.set(target, found)
    }
    const other = await found
    return other !== undefined && allows(other, 'view', user, row)
  }
  return {
    ...access,
    can: {
      import: access.can.import && (create || mayUpdate),
      update: access.can.update && mayUpdate,
      export: access.can.export && viewAny,
    },
    filters: {
      ...access.filters,
      view: both(access.filters.view, scope),
      // A created row must land inside the actor's scope (checked after the write, in its
      // transaction): no row created in another branch or for another owner.
      create: both(access.filters.create, scope),
      // The upsert lookup reads rows: one the actor can't see is "not found", never updated; and
      // an updated row must stay inside the scope.
      update: both(access.filters.update, scope),
    },
    fields: {
      ...access.fields,
      ...(readable === undefined
        ? {}
        : { read: read === undefined ? readable : intersect(read, readable) }),
    },
    policy: {
      model,
      view: (row) => allows(policy, 'view', user, row),
      // `before()` decides `view` for every row when it answers (its answer is the row filter);
      // otherwise each exported row is asked.
      checkEachRow: early === undefined,
      create,
      update: (row) => allows(policy, 'update', user, row),
      relatedView,
    },
  }
}

/**
 * Throw `policy_required` unless an actor's access carries the policy of `model` (the engines call
 * this, so an export or import can't skip the policy by being called directly).
 *
 * @example
 * requirePolicy(access, definition.model)
 */
export function requirePolicy(access: Access, model: ModelLike): void {
  if (access.kind === 'system') return
  if (access.policy?.model !== model)
    throw new ImportExportError('policy_required', { params: { model: model.name } })
}

/**
 * The running app's `PolicyRegistry`, or `undefined` outside an app (a plain script, a unit test)
 * or when none is bound. The registry is a container token (integration map, connection 2).
 */
function appPolicies(): ModelPolicies | undefined {
  let container: ReturnType<typeof app>['container']
  try {
    container = app().container
  } catch {
    // No running application: the caller must pass `policies` explicitly.
    return undefined
  }
  return container.has(PolicyRegistryToken) ? container.make(PolicyRegistryToken) : undefined
}

/** The policy's list scope as a row filter: `before` → `viewScope` → `view` (rows checked one by one). */
async function scopeFilter(
  policy: Policy<unknown>,
  user: AuthUser,
  early: boolean | undefined,
  model: string,
): Promise<QueryFilter> {
  // Only a literal `true` allows, as in the framework's gate: anything else (a promise from an
  // async `before`, a truthy number) is a refusal, never "every row".
  if (early !== undefined) return early === true ? TRUE : FALSE
  if (typeof policy.viewScope === 'function') {
    const scope: unknown = await policy.viewScope(user)
    if (scope === true) return TRUE
    if (scope === false) return FALSE
    if (Array.isArray(scope))
      return { op: 'and', filters: scope.map((item) => constraintFilter(item, model)) }
    throw invalidPolicy(model, 'viewScope() must return true, false or a list of constraints')
  }
  // No viewScope: every row is read and `view(user, row)` decides for each (see PolicyChecks).
  // No `view` at all allows no row (deny by default).
  return typeof policy.view === 'function' ? TRUE : FALSE
}

/** The fields `readableFields()` names, or `undefined` for every field. */
async function readableFields(
  policy: Policy<unknown>,
  user: AuthUser,
  early: boolean | undefined,
  model: string,
): Promise<ReadonlySet<string> | undefined> {
  if (early === true || typeof policy.readableFields !== 'function') return undefined
  const fields: unknown = await policy.readableFields(user)
  if (fields === undefined) return undefined
  if (Array.isArray(fields) && fields.every((field) => typeof field === 'string'))
    return new Set(fields)
  throw invalidPolicy(model, 'readableFields() must return a list of field names, or undefined')
}

/**
 * A `viewScope()` constraint (`{ column, equals }` / `{ anyOf: [...] }`) as a contracts filter, so
 * it binds through `wherePolicy` like every other row filter (columns checked by the ORM, values
 * bound). `anyOf: []` matches nothing, as in the framework's list query.
 */
function constraintFilter(value: unknown, model: string): QueryFilter {
  if (typeof value === 'object' && value !== null) {
    const anyOf: unknown = Reflect.get(value, 'anyOf')
    if (Array.isArray(anyOf)) {
      if (anyOf.length === 0) return FALSE
      return { op: 'or', filters: anyOf.map((member) => constraintFilter(member, model)) }
    }
    const column: unknown = Reflect.get(value, 'column')
    if (typeof column === 'string' && Object.hasOwn(value, 'equals')) {
      const equals: unknown = Reflect.get(value, 'equals')
      if (equals === null) return { op: 'isNull', field: column }
      if (typeof equals === 'string' || typeof equals === 'number' || typeof equals === 'boolean')
        return { op: 'eq', field: column, value: equals }
    }
  }
  throw invalidPolicy(
    model,
    'each viewScope() constraint must be { column, equals } (a string, number, boolean or null) or { anyOf: [...] }',
  )
}

/** Both filters (an absent one restricts nothing). */
function both(a: QueryFilter | undefined, b: QueryFilter): QueryFilter {
  if (a === undefined || a.op === 'true') return b
  if (b.op === 'true') return a
  return { op: 'and', filters: [a, b] }
}

function intersect(a: ReadonlySet<string>, b: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...a].filter((name) => b.has(name)))
}

function invalidPolicy(model: string, reason: string): ImportExportError {
  return new ImportExportError('invalid_policy', { params: { model, reason } })
}
