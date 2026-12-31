/**
 * The install-time tenancy reader: the local one (framework 0.4/0.5) and the hand-over to the
 * framework's own reader (`readAppTenancy`, framework 0.6+), including every fail-closed case.
 */
import { DevkitError } from '@strutvane/framework/devkit'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TENANT_COLUMN,
  type FrameworkTenancyReader,
  frameworkTenancyReader,
  planTenancy,
  TENANCY_FILE,
  TENANT_COLUMN,
  tenancyFromSource,
  withoutComments,
} from '../src/install/tenancy.ts'

/** An install context over in-memory files. */
function context(files: Record<string, string>, answers: Record<string, unknown> = {}) {
  return {
    answers,
    fs: {
      exists: async (path: string) => Object.hasOwn(files, path),
      read: async (path: string) => {
        const text = files[path]
        if (text === undefined) throw new Error(`no ${path}`)
        return text
      },
    },
  } as unknown as Parameters<typeof planTenancy>[0]
}

const plan = (
  files: Record<string, string>,
  answers: Record<string, unknown> = {},
  reader?: FrameworkTenancyReader,
) => planTenancy(context(files, answers), { command: 'install:import-export', reader })

describe('tenancyFromSource', () => {
  it.each([
    ['export default { enabled: true }', true, 'tenant_id'],
    ['export default { "enabled": false, "column": "team_id" }', false, 'team_id'],
    ["export default { 'enabled': true, 'column': 'org_id' }", true, 'org_id'],
    ['export default {\n  enabled:true,\n  column: `team_id`,\n}', true, 'team_id'],
  ])('reads %j', (source, enabled, column) => {
    expect(tenancyFromSource(source)).toEqual({ enabled, column })
  })

  it('ignores comments, longer key names and strings that look like keys', () => {
    expect(tenancyFromSource('// enabled: true\nexport default { enabled: false }').enabled).toBe(
      false,
    )
    expect(tenancyFromSource('/* enabled: false */ export default { enabled: true }').enabled).toBe(
      true,
    )
    expect(tenancyFromSource('export default { isEnabled: true }').enabled).toBeUndefined()
    expect(tenancyFromSource("export default { note: 'a // b', enabled: true }").enabled).toBe(true)
  })

  it('says "unknown", never "off", for a computed value or two different answers', () => {
    expect(tenancyFromSource("export default { enabled: env('TEAMS') }").enabled).toBeUndefined()
    expect(tenancyFromSource('export default { enabled: on }').enabled).toBeUndefined()
    expect(
      tenancyFromSource('const a = { enabled: true }\nexport default { enabled: false }').enabled,
    ).toBeUndefined()
    expect(tenancyFromSource('export default {}').enabled).toBeUndefined()
  })

  it('keeps an unsafe column out of the migration', () => {
    expect(tenancyFromSource('export default { enabled: true, column: "x\'); drop" }').column).toBe(
      DEFAULT_TENANT_COLUMN,
    )
    expect(tenancyFromSource('export default { enabled: true, column: "Team" }').column).toBe(
      DEFAULT_TENANT_COLUMN,
    )
  })

  it('never throws, and the column is always a safe identifier (any text)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (text) => {
        const { column } = tenancyFromSource(text)
        expect(TENANT_COLUMN.test(column)).toBe(true)
      }),
    )
  })

  it('withoutComments keeps strings intact, including an unterminated comment at the end', () => {
    expect(withoutComments("a = '//x' // y")).toBe("a = '//x' ")
    expect(withoutComments('a /* b')).toBe('a  ')
    expect(withoutComments('s = "a\\"//"')).toBe('s = "a\\"//"')
  })
})

describe('planTenancy (local reader: framework 0.4 and 0.5)', () => {
  it('no config/tenancy.ts means no teams', async () => {
    await expect(plan({})).resolves.toEqual({ tenancy: false, column: 'tenant_id' })
  })

  it('reads the file, and an answer wins over it while keeping its column', async () => {
    const teams = { [TENANCY_FILE]: 'export default { "enabled": true, "column": "team_id" }' }
    await expect(plan(teams)).resolves.toEqual({ tenancy: true, column: 'team_id' })
    await expect(plan(teams, { tenancy: false })).resolves.toMatchObject({ tenancy: false })
    await expect(
      plan({ [TENANCY_FILE]: 'export default { enabled: false }' }, { tenancy: true }),
    ).resolves.toEqual({ tenancy: true, column: 'tenant_id' })
  })

  it('fails closed with the flags to use when the file is unclear', async () => {
    const error = await plan({ [TENANCY_FILE]: 'export default { enabled: isTeams() }' }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DevkitError)
    expect((error as DevkitError).code).toBe('installer_failed')
    expect((error as Error).message).toMatch(/install:import-export --tenancy[\s\S]*--no-tenancy/)
    // A non-boolean answer is not an answer.
    await expect(
      plan({ [TENANCY_FILE]: 'export default { enabled: isTeams() }' }, { tenancy: 'yes' }),
    ).rejects.toThrow(/not clear/)
  })
})

describe('planTenancy (framework reader: framework 0.6+)', () => {
  it('finds readAppTenancy on the devkit module only when it is a function', () => {
    const reader: FrameworkTenancyReader = async () => undefined
    expect(frameworkTenancyReader({ readAppTenancy: reader })).toBe(reader)
    expect(frameworkTenancyReader({})).toBeUndefined()
    expect(frameworkTenancyReader({ readAppTenancy: 'no' })).toBeUndefined()
  })

  it("uses the framework's answer instead of the local reader", async () => {
    // The file would read as "off" locally; the framework's reader is what counts.
    const files = { [TENANCY_FILE]: 'export default { enabled: false }' }
    await expect(plan(files, {}, async () => ({ column: 'org_id' }))).resolves.toEqual({
      tenancy: true,
      column: 'org_id',
    })
    await expect(plan(files, {}, async () => undefined)).resolves.toEqual({
      tenancy: false,
      column: 'tenant_id',
    })
  })

  it("turns the framework's tenancy_unreadable into the install refusal, and an answer still wins", async () => {
    const unreadable: FrameworkTenancyReader = async () => {
      throw new DevkitError('installer_failed', 'config/tenancy.ts: enabled is computed')
    }
    await expect(plan({}, {}, unreadable)).rejects.toThrow(
      /not clear[\s\S]*enabled is computed[\s\S]*--tenancy/,
    )
    await expect(plan({}, { tenancy: true }, unreadable)).resolves.toEqual({
      tenancy: true,
      column: 'tenant_id',
    })
  })

  it('refuses an unsafe column even from the framework reader', async () => {
    await expect(plan({}, {}, async () => ({ column: "x'); drop" }))).rejects.toThrow(/not clear/)
  })
})
