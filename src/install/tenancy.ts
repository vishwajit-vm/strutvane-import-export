/**
 * Does the app have teams, and which column holds each row's tenant? The installer asks before it
 * writes the migration: in a teams app a table without the tenant column leaks rows between teams
 * (or is refused by the ORM's tenant guard at runtime), and in an app without teams a tenant
 * column can never be filled.
 *
 * Order:
 * 1. An explicit answer (`--tenancy` / `--no-tenancy`, a boolean) wins.
 * 2. Framework 0.6 and later: the framework's own reader, `readAppTenancy` from
 *    `@strutvane/framework/devkit` (RFC-0029 §2). It reads `config/index.ts` and `config/tenancy.ts`
 *    as text and throws when it can't be sure.
 * 3. Framework 0.4 and 0.5 don't export that reader, so this module keeps a small one with the same
 *    rule: `config/tenancy.ts` read as text and never run, the `enabled` key bare or quoted (the
 *    installer writes JSON-style `"enabled": true`), comments never count. A missing file means no
 *    teams, as at runtime.
 *    TODO(https://github.com/vishwajit-vm/strutvane-framework/issues/151): drop the local reader
 *    once framework 0.6 is this package's floor.
 *
 * Unlike a guess, both readers **fail closed**: when the file exists but doesn't say `true` or
 * `false` plainly, the install stops before anything is written and asks for the flag, because a
 * wrong "off" would write team data without a tenant column.
 *
 * @module
 */
import { DevkitError, type DevkitInstallContext } from '@strutvane/framework/devkit'

/** The tenant column `t.tenant()` uses when `config/tenancy.ts` names none. */
export const DEFAULT_TENANT_COLUMN = 'tenant_id'

/** Where the tenancy switch lives, relative to the app root. */
export const TENANCY_FILE = 'config/tenancy.ts'

/** A column name that is safe to write into generated code (and what the framework accepts). */
export const TENANT_COLUMN: RegExp = /^[a-z_][a-z0-9_]{0,62}$/

/** The read half of the installer's file system: what a tenancy reader needs. */
export interface TenancyFs {
  exists(path: string): Promise<boolean>
  read(path: string): Promise<string>
}

/**
 * The framework's reader (`readAppTenancy`, framework 0.6+): `{ column }` when teams are on,
 * `undefined` when off; throws when the app's files don't say for certain.
 */
export type FrameworkTenancyReader = (
  fs: TenancyFs,
) => Promise<{ readonly column: string } | undefined>

/** What the installer builds for. */
export interface TenancyPlan {
  /** Give the tables the tenant column. */
  readonly tenancy: boolean
  /** The tenant column (only used when `tenancy` is true). */
  readonly column: string
}

/** What `config/tenancy.ts` says: `enabled` only when the file says it with a plain literal. */
export interface TenancySource {
  readonly enabled: boolean | undefined
  readonly column: string
}

/**
 * The framework's `readAppTenancy`, when the installed framework exports it (0.6+), else
 * `undefined`. Looked up at run time because this package still accepts framework 0.4 and 0.5.
 *
 * @example
 * const reader = frameworkTenancyReader(await import('@strutvane/framework/devkit'))
 */
export function frameworkTenancyReader(module: object): FrameworkTenancyReader | undefined {
  const reader: unknown = Reflect.get(module, 'readAppTenancy')
  return typeof reader === 'function' ? (reader as FrameworkTenancyReader) : undefined
}

/**
 * Remove `//` and `/* *\/` comments outside string and template literals, so text in a comment
 * (the skeleton's own comment mentions `enabled: true`) or a `//` inside a string never counts.
 *
 * @example
 * withoutComments('a: 1 // enabled: true') // 'a: 1 '
 */
export function withoutComments(source: string): string {
  let out = ''
  let quote: string | undefined
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i)
    const next = source.charAt(i + 1)
    if (quote !== undefined) {
      out += char
      if (char === '\\') {
        out += next
        i += 1
      } else if (char === quote) quote = undefined
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
      out += char
    } else if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      i = end === -1 ? source.length : end - 1
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 1
      out += ' '
    } else out += char
  }
  return out
}

// A key, bare or quoted, that is not the end of a longer name (`isEnabled: true` doesn't count).
const ENABLED = /(?<![\w$])(["'`]?)enabled\1\s*:\s*([A-Za-z_$][\w$]*)/g
const COLUMN = /(?<![\w$])(["'`]?)column\1\s*:\s*(["'`])([^"'`\\\n]{1,64})\2/

/**
 * Read `config/tenancy.ts`'s text: `enabled` is `true`/`false` only when every `enabled` key in
 * the code says the same plain literal; anything else (a computed value, two different answers)
 * is `undefined`. The column must be a plain lowercase identifier, else the default.
 *
 * @example
 * tenancyFromSource('export default { "enabled": true, "column": "team_id" }')
 * // { enabled: true, column: 'team_id' }
 */
export function tenancyFromSource(source: string): TenancySource {
  const code = withoutComments(source)
  const values = new Set([...code.matchAll(ENABLED)].map((match) => match[2]))
  const only = values.size === 1 ? [...values][0] : undefined
  const column = COLUMN.exec(code)?.[3]
  return {
    enabled: only === 'true' ? true : only === 'false' ? false : undefined,
    column: column !== undefined && TENANT_COLUMN.test(column) ? column : DEFAULT_TENANT_COLUMN,
  }
}

/** The message when the app's tenancy can't be read for certain. */
function unclear(command: string, cause?: unknown): DevkitError {
  const reason = cause instanceof Error ? ` (${cause.message})` : ''
  return new DevkitError(
    'installer_failed',
    `It is not clear whether this app has teams: ${TENANCY_FILE} does not say enabled: true or enabled: false as a plain value${reason}. Nothing was changed.\n  → Run node strut ${command} --tenancy (an app with teams) or --no-tenancy.`,
    cause instanceof Error ? { cause } : undefined,
  )
}

/** The local reader (framework 0.4/0.5): `undefined` when the file doesn't say for certain. */
async function readLocally(fs: TenancyFs): Promise<TenancyPlan | undefined> {
  if (!(await fs.exists(TENANCY_FILE))) return { tenancy: false, column: DEFAULT_TENANT_COLUMN }
  const { enabled, column } = tenancyFromSource(await fs.read(TENANCY_FILE))
  return enabled === undefined ? undefined : { tenancy: enabled, column }
}

/**
 * Decide tenancy for an install (see the module docs for the order). Throws `DevkitError`
 * `installer_failed` before anything is written when it can't be decided.
 *
 * @example
 * const { tenancy, column } = await planTenancy(ctx, { command: 'install:import-export', reader })
 */
export async function planTenancy(
  ctx: Pick<DevkitInstallContext, 'fs' | 'answers'>,
  options: { readonly command: string; readonly reader: FrameworkTenancyReader | undefined },
): Promise<TenancyPlan> {
  const { command, reader } = options
  const read = async (): Promise<TenancyPlan | undefined> => {
    if (reader === undefined) return readLocally(ctx.fs)
    const found = await reader(ctx.fs)
    return found === undefined
      ? { tenancy: false, column: DEFAULT_TENANT_COLUMN }
      : { tenancy: true, column: found.column }
  }
  const answer = ctx.answers['tenancy']
  if (typeof answer === 'boolean') {
    // The answer decides on/off; the column still comes from the app when it can be read.
    const found = await read().catch(() => undefined)
    return {
      tenancy: answer,
      column: found?.tenancy === true ? found.column : DEFAULT_TENANT_COLUMN,
    }
  }
  let found: TenancyPlan | undefined
  try {
    found = await read()
  } catch (error) {
    throw unclear(command, error)
  }
  if (found === undefined) throw unclear(command)
  // A framework reader is trusted for its own rules, but its column still reaches generated code.
  if (!TENANT_COLUMN.test(found.column)) throw unclear(command)
  return found
}
