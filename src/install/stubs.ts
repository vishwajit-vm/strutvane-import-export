/**
 * The files the installer writes into an app: `config/import-export.ts` and the job-tables
 * migration. The app owns them afterwards (Laravel's "publish"), so the installer never overwrites
 * them.
 *
 * The migration's file name carries a fixed timestamp, so installing twice (or in any order with
 * other packages) never creates a second copy: the installer only writes it when it is missing.
 *
 * @module
 */
import { MIGRATION_NAME } from '../migration.ts'

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/import-export.ts'

/** The migration's file name (without folder). */
export const MIGRATION_FILE_NAME: string = `2026_12_06_000000_${MIGRATION_NAME}.ts`

/** Where the installer writes the migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source. It is not listed in `config/index.ts`: it imports the app's model
 * classes, so it is not plain data for the config loader. The app passes it to
 * `createImportExport({ config, storage, logger })` itself.
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// Import and export (@strutvane/import-export): the models people may import into and export.
// Nothing is importable until you list it here. Pass this config to createImportExport() with the
// app's storage manager and logger (README: "Set up"). A user needs both the permission
// (<resource>.export, .create, .update from config/auth.ts) and the model's policy
// (app/policies/<model>.policy.ts: viewAny, viewScope, view, create, update), which picks the rows.
// A model without a policy can't be imported or exported by users (scripts use systemAccess()).
import { defineImportExport } from '@strutvane/import-export'
// import { importable } from '@strutvane/import-export'
// import { Contact } from '../app/models/contact.ts'

export default defineImportExport({
  models: {
    // contacts: importable(Contact, { uniqueBy: ['email'], exportColumns: ['name', 'email'] }),
  },
  // Also: disk, importDirectory ('imports'), exportDirectory ('exports'), chunkSize (500),
  // maxReportedErrors, maxDryRunsPerHour (30 per actor) and limits (DEFAULT_LIMITS).
})
`
