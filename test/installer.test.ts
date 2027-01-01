/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, refusals, idempotence and uninstall.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_PATH, CONFIG_SOURCE, MIGRATION_PATH } from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { migrationSource, TABLES } from '../src/migration.ts'

const PROVIDERS = `import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'

export default { app } satisfies ConfigFiles
`

/** The skeleton's config/tenancy.ts: plain keys, and a comment that mentions `enabled: true`. */
const SKELETON_TENANCY = (enabled: boolean): string =>
  `// Teams are off. The installer writes \`enabled: true\` when you answer yes to teams.
export default {
  enabled: ${enabled},
  column: 'tenant_id',
}
`

/** create-strutvane 0.5.x's --teams output (JSON-style keys), as seen in a real app on 2026-12-29. */
const INSTALLER_TEAMS = (column = 'tenant_id'): string =>
  `// Teams: each customer company sees only its own data. Isolation: the ORM tenant scope, plus PostgreSQL row-level security as a second lock.
// \`node strut migrate\` and \`db:seed\` read this file directly, so keep it plain data.
export default {
  "enabled": true,
  "column": "${column}",
  "resolver": "switcher"
}
`

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A fresh app with the skeleton's files; `tenancy` is the config/tenancy.ts text, if any. */
function app(tenancy?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'sv-ie-install-'))
  roots.push(root)
  for (const dir of ['bootstrap', 'config', join('database', 'migrations')])
    mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  if (tenancy !== undefined) writeFileSync(join(root, 'config', 'tenancy.ts'), tenancy)
  writeFileSync(join(root, '.env'), 'APP_NAME=Shop\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "shop", "private": true }\n')
  return root
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes the config and the migration, and nothing else, in a fresh app', async () => {
    const root = app(SKELETON_TENANCY(false))
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(result.changes.map((change) => change.path).sort()).toEqual(
      [CONFIG_PATH, MIGRATION_PATH].sort(),
    )
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, MIGRATION_PATH)).toBe(migrationSource({ tenancy: false }))
    // No provider, config-index entry or .env key: the package has none to add.
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, '.env')).toBe('APP_NAME=Shop\n')
    expect(result.messages.map((message) => message.message).join('\n')).toMatch(
      /Teams are off.*node strut migrate/s,
    )
    expect(installerDefault).toBe(installer)
  })

  it('treats an app without config/tenancy.ts as an app without teams', async () => {
    const root = app()
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it("follows the app's teams setting, in the installer's JSON-style file too, with its column", async () => {
    const teams = app(INSTALLER_TEAMS())
    await runInstaller(installer, { projectRoot: teams })
    expect(read(teams, MIGRATION_PATH)).toBe(migrationSource({ tenancy: true }))
    const custom = app(INSTALLER_TEAMS('team_id'))
    await runInstaller(installer, { projectRoot: custom })
    expect(read(custom, MIGRATION_PATH)).toContain("t.tenant('team_id')")
    const on = app(SKELETON_TENANCY(true))
    await runInstaller(installer, { projectRoot: on })
    expect(read(on, MIGRATION_PATH)).toContain('t.tenant()')
  })

  it('lets --tenancy / --no-tenancy win over the file', async () => {
    const forcedOn = app(SKELETON_TENANCY(false))
    await runInstaller(installer, { projectRoot: forcedOn, answers: { tenancy: true } })
    expect(read(forcedOn, MIGRATION_PATH)).toContain('t.tenant()')
    const forcedOff = app(INSTALLER_TEAMS())
    await runInstaller(installer, { projectRoot: forcedOff, answers: { tenancy: false } })
    expect(read(forcedOff, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('refuses, writing nothing, when config/tenancy.ts does not say true or false plainly', async () => {
    const root = app("export default { enabled: process.env['TEAMS'] === 'on' }\n")
    await expect(runInstaller(installer, { projectRoot: root })).rejects.toThrow(
      /not clear whether this app has teams[\s\S]*--tenancy[\s\S]*--no-tenancy/,
    )
    expect(() => read(root, CONFIG_PATH)).toThrow()
    expect(() => read(root, MIGRATION_PATH)).toThrow()
    // The flag settles it.
    await runInstaller(installer, { projectRoot: root, answers: { tenancy: false } })
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('refuses when the existing migration disagrees with the tenancy setting', async () => {
    const root = app(SKELETON_TENANCY(false))
    await runInstaller(installer, { projectRoot: root })
    await expect(
      runInstaller(installer, { projectRoot: root, answers: { tenancy: true } }),
    ).rejects.toThrow(/without a tenant column, but tenancy is on[\s\S]*migrate:rollback/)
    expect(read(root, MIGRATION_PATH)).toBe(migrationSource({ tenancy: false }))
  })

  it('is idempotent: a second run changes nothing, and the app’s own config is kept', async () => {
    const root = app(INSTALLER_TEAMS())
    writeFileSync(join(root, CONFIG_PATH), '// mine\nexport default {}\n')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\nexport default {}\n')
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
    const again = await runInstaller(installer, { projectRoot: root })
    expect(again.changes).toEqual([])
  })

  it('a fresh app is idempotent from the first run', async () => {
    expect(await checkIdempotent(installer, { projectRoot: app(SKELETON_TENANCY(false)) })).toEqual(
      [],
    )
  })

  it('uninstall changes nothing and keeps the files', async () => {
    const root = app(SKELETON_TENANCY(false))
    await runInstaller(installer, { projectRoot: root })
    const result = await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(result.changes).toEqual([])
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain(TABLES.imports)
  })

  it.each([false, true])(
    'the written migration replays in the framework sandbox, internal (tenancy %s)',
    async (tenancy) => {
      const root = tenancy ? app(INSTALLER_TEAMS('team_id')) : app(SKELETON_TENANCY(false))
      await runInstaller(installer, { projectRoot: root })
      const replay = await replayInSandbox(join(root, 'database', 'migrations'))
      for (const name of Object.values(TABLES)) {
        const table = replay.state.tables.find((t) => t.name === name)
        expect(table?.internal).toBe(true)
        const tenant = table?.columns.find((c) => c.tenant === true)
        expect(tenant?.name).toBe(tenancy ? 'team_id' : undefined)
      }
    },
  )
})

describe('migrationSource', () => {
  it("writes the framework's default column bare and another column by name", () => {
    expect(migrationSource({ tenancy: true })).toContain('t.tenant()\n')
    expect(migrationSource({ tenancy: true, column: 'team_id' })).toContain("t.tenant('team_id')")
    expect(migrationSource({ tenancy: false, column: 'team_id' })).not.toContain('t.tenant(')
  })

  it('refuses a column that is not a plain lowercase identifier', () => {
    for (const column of ["x'); drop", 'Team', '', 'a'.repeat(64), 'team id'])
      expect(() => migrationSource({ tenancy: true, column })).toThrow(/lowercase column name/)
  })
})
