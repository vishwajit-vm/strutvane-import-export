/**
 * `@strutvane/import-export/installer`: what `node strut install:import-export` (and
 * `node strut add import-export`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. decides tenancy first (`--tenancy` / `--no-tenancy`, else the app's `config/tenancy.ts`:
 *    `install/tenancy.ts`). An unclear setting, or an existing migration that disagrees with it,
 *    stops the install before anything is written, with the steps to fix it;
 * 2. writes `config/import-export.ts` (never overwriting yours);
 * 3. writes the job-tables migration (fixed name, so installing twice never makes a second copy),
 *    with the tenant column when the app has teams.
 *
 * Nothing else: the package has no service provider, routes, screens or `.env` keys today. The app
 * creates the service itself (`createImportExport({ config, storage, logger })`, README "Set up").
 * Every step is idempotent and independent of other packages, so re-running it changes nothing and
 * the install order never changes the result (ECOSYSTEM rule 3).
 *
 * Uninstall changes nothing and says so: the config file, the migration and the tables are the
 * app's (dropping data is a migration's decision, never a side effect).
 *
 * @module
 */

import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import * as devkit from '@strutvane/framework/devkit'
import { CONFIG_PATH, CONFIG_SOURCE, MIGRATION_PATH } from './install/stubs.ts'
import { frameworkTenancyReader, planTenancy, type TenancyPlan } from './install/tenancy.ts'
import { migrationSource } from './migration.ts'

const COMMAND = 'install:import-export'

/** Whether a migration's source gives its tables the tenant column (`t.tenant(`), comments ignored. */
function hasTenantColumn(source: string): boolean {
  return /\bt\.tenant\(/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''))
}

/**
 * Write the migration, or keep it when it is there and agrees with `plan`. A migration that
 * disagrees stops the install (nothing is written: the devkit discards the staged changes).
 */
async function writeMigration(ctx: DevkitInstallContext, plan: TenancyPlan): Promise<void> {
  if (!(await ctx.fs.exists(MIGRATION_PATH))) {
    await ctx.fs.write(MIGRATION_PATH, migrationSource(plan))
    return
  }
  const tenant = hasTenantColumn(await ctx.fs.read(MIGRATION_PATH))
  if (tenant === plan.tenancy) {
    ctx.log.info(`${MIGRATION_PATH} exists and matches the tenancy setting; kept as it is.`)
    return
  }
  throw new devkit.DevkitError(
    'installer_failed',
    `${MIGRATION_PATH} was written ${tenant ? 'with' : 'without'} a tenant column, but tenancy is ${plan.tenancy ? 'on' : 'off'}. Nothing was changed.\n  → If node strut migrate has not run it yet: delete ${MIGRATION_PATH} and run node strut ${COMMAND} again. If it has: roll it back first (node strut migrate:rollback until node strut migrate:status shows it as pending), then delete it and install again.`,
  )
}

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop', answers: { tenancy: true } })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/import-export',
  description: 'Import and export: config file and job-tables migration',
  async install(ctx: DevkitInstallContext): Promise<void> {
    // First, before anything is written.
    const plan = await planTenancy(ctx, {
      command: COMMAND,
      reader: frameworkTenancyReader(devkit),
    })
    if (await ctx.fs.exists(CONFIG_PATH)) ctx.log.info(`${CONFIG_PATH} exists; kept as it is.`)
    else await ctx.fs.write(CONFIG_PATH, CONFIG_SOURCE)
    await writeMigration(ctx, plan)
    ctx.log.info(
      plan.tenancy
        ? `Teams are on: the job tables get the tenant column ${plan.column}, so each team sees only its own imports and exports.`
        : 'Teams are off: the job tables have no tenant column. If the app has teams, run install:import-export --tenancy before migrating.',
    )
    ctx.log.info('Run `node strut migrate` to create the job tables.')
    ctx.log.info(
      `List the importable models in ${CONFIG_PATH}, then create the service with createImportExport({ config, storage, logger }) (README: "Set up").`,
    )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    ctx.log.info(
      `Nothing to remove: kept ${CONFIG_PATH}, ${MIGRATION_PATH} and the tables. Remove them yourself if you no longer need them (roll the migration back first).`,
    )
  },
}

export default installer
