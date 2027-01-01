# strutvane-import-export

**Import and export** for Strutvane: CSV and Excel (XLSX) imports and exports for your models, with column mapping, dry runs, per-row reports, resumable jobs, upserts, and the caller's permissions applied to rows, fields and references.

| | |
|---|---|
| Package | `@strutvane/import-export` |
| Status | **0.1.x**: the library (service, engines, CSV/XLSX readers and writers) and its installer (`node strut add import-export`). The `import`/`export` console commands are not built yet. |
| Needs | `@strutvane/framework` 0.4, 0.5 or 0.6 (peer) |
| Part of | [Strutvane](https://github.com/vishwajit-vm/strutvane), a TypeScript framework and package ecosystem for B2B apps, in the spirit of Laravel |
| Docs | https://strutvane-docs.vercel.app/ |
| License | MIT © Vishwajit Mall |

## Install

```bash
node strut add import-export     # or: npm install @strutvane/import-export
```

It has no runtime dependencies besides the framework. XLSX is read and written by the package's own code on `node:zlib`, so there is no ExcelJS or SheetJS in your tree.

### What the installer does

`node strut add import-export` (or `node strut install:import-export` once the package is installed) writes two files and changes nothing else:

| File | What it is |
|---|---|
| `config/import-export.ts` | The models that may be imported and exported (none until you list them; [Set up](#set-up) step 1). An existing file is kept. |
| `database/migrations/2026_12_06_000000_create_import_export_tables.ts` | The job tables (`imports`, `failed_import_rows`, `exports`, `import_mappings`), all internal: no API resource, screen or sidebar entry. |

- **Teams.** In an app with teams every job table gets the tenant column, named as in `config/tenancy.ts`. The installer reads that file as text and never runs it. When it can't tell for sure (for example `enabled: env('TEAMS')`), it stops before writing anything and asks you to run it again with `--tenancy` or `--no-tenancy`. Either flag always wins over the file.
- **Safe to run again.** A second run changes nothing: your config file is never overwritten, and the migration has a fixed name, so it is never written twice. If the existing migration disagrees with the tenancy setting, the installer stops and says how to fix it (roll it back first if it has already run).
- **No service provider, routes or `.env` keys.** The package has none yet: you create the service yourself ([Set up](#set-up) step 3).
- **Uninstall** (`node strut remove import-export`) keeps the config file, the migration and the tables: dropping data is a migration's job, never a side effect.
- Wrote the migration yourself under another name before 0.1.1? Delete one of the two before `node strut migrate`, since both create the same tables.

Then run `node strut migrate`.

## Set up

1. **Register the models** that may be imported or exported (the installer wrote this file with an empty list):

   ```ts
   // config/import-export.ts
   import { defineImportExport, importable } from '@strutvane/import-export'
   import { Contact } from '../app/models/contact.ts'

   export default defineImportExport({
     models: {
       contacts: importable(Contact, { uniqueBy: ['email'], exportColumns: ['name', 'email'] }),
     },
   })
   ```

   Other options: `disk`, `importDirectory` (default `imports`), `exportDirectory` (default `exports`), `chunkSize` (rows per transaction, default 500), `maxReportedErrors`, `maxDryRunsPerHour` (default 30 per actor) and `limits` (see below). Per model: `allowHidden`, `rules`, `resourceType`, `referenceTypes` and `limits`.

2. **Create the job tables:** `node strut migrate` (the installer wrote the migration). Without the installer, write one from `migrationSource({ tenancy, column })` into `database/migrations/` (it adds `t.tenant()`, or `t.tenant('<column>')`, when your app uses tenancy).

3. **Create the service** with the app's storage manager:

   ```ts
   import { createImportExport } from '@strutvane/import-export'

   const service = createImportExport({ config, storage, logger })
   ```

   Each model's policy comes from the app's `PolicyRegistry` (`app/policies/<model>.policy.ts`). Outside a running app, pass `policies` (anything with `discover(model)`, such as the registry).

## Use

Every call takes the caller's access and, in a tenancy app, the tenant:

```ts
import { accessFromPermissions } from '@strutvane/import-export'

const access = await accessFromPermissions(permissions, actor, 'contact')

// Import: upload, look at the headings, try it, then run it.
const job = await service.upload('contacts', { name: file.clientName, body: file.stream() }, { access })
const inspection = await service.inspect(job.id, { access }) // headings, suggested mapping, sample rows
const report = await service.dryRun(job.id, { access, upsertBy: ['email'] }) // writes, then rolls back
const result = await service.start(job.id, { access, upsertBy: ['email'], onError: 'skip' })

// Export: write the file to storage, then stream it to the user.
const exported = await service.export({ model: 'contacts', format: 'xlsx', access })
const { fileName, contentType, body } = await service.download(exported.id, { access })
```

Also: `resume(jobId)` continues an interrupted import, `job(jobId)` and `failures(jobId)` report on it, and `saveMapping` / `mappings` keep named column mappings. Scripts and seeders can use `systemAccess()` instead of an actor's access.

## Safety

> **Global tables: the permission alone is not a row rule.** On a table without a tenant (team) column, a role grant such as `patients.export` covers every row of every team. The rows a user may import or export are decided by the **model's own policy**, the same one the model's CRUD API uses. Give every imported or exported model a policy with `viewScope()` (for example, "rows of my branch" or "my own rows"), and check it with a user of each role before you go live.

- **How access is decided.** A user needs **both**: the permission (below), and the model's class policy, which then narrows it. `viewAny` must allow an export; `viewScope` is added to every exported page and to the upsert lookup of an import; `view(user, row)` re-checks every exported row; `readableFields` limits columns, filters and match keys; `create(user)` and `update(user, row)` decide each written row, and after the write the stored row must still pass `view` (and `update`), so an import can't move or create a row outside the user's reach (it is rolled back). An upsert never matches a row `view` refuses. A referenced row must pass the referenced model's policy `view` when that model is registered in `config/import-export.ts` or named in the model's `referenceModels` option (`{ branches: Branch }`). The policy never widens a permission. A model without a policy can't be imported or exported by a user (deny by default). The service applies the policy on every call; `exportRows` and `runImport` refuse a user's access that didn't go through `withModelPolicy()` (`policy_required`). `systemAccess()` (scripts, seeders, the CLI) is not asked. The policy is the one `PolicyRegistry` finds for the model (`app/policies/<model>.policy.ts` or `register()`): a policy a resource controller sets itself, or route middleware such as `can:`/`role:`, only protect that controller's routes, so keep the model's registered policy at least as strict.
- **Permissions.** `accessFromPermissions` reads `<resource>.view`, `.export`, `.create` and `.update` from the app's PermissionProvider (`@strutvane/auth`). Export is its own permission. Row filters are applied on every export page and re-checked after every import write. Columns are narrowed to the fields the actor may read (and write, when the provider exposes writable fields). References to other tables are checked against the referenced resource's `view` rules (and, for a registered model, its policy): a missing id and one the actor can't see give the same `invalid_reference`. Register the referenced models too, or name them in `referenceModels`, so their policies apply; a referenced table that is neither only gets the provider's `view` filter.
- **Columns.** Imports write fillable columns only, never system, tenant, hidden or secret columns (`allowHidden` opts one in). Exports never include hidden, secret or tenant columns.
- **Files.** Upload size, row, column, cell and ZIP limits (`DEFAULT_LIMITS`: 20 MB, 100,000 rows, 200 columns, plus zip-bomb guards) are checked while streaming. The XML reader has no DTD support, so no XXE or entity expansion.
- **Formula injection.** Exported text cells that a spreadsheet would run as a formula are prefixed with `'`; imports undo exactly that prefix.
- **Dry runs** are capped per actor per hour, because a dry run can answer questions about data the actor can't see.
- **Audit.** Every export emits one audit event (model, format, columns, filter names, row count, outcome); by default it goes to the framework logger.

Errors are `ImportExportError` with a stable lowercase `code` and catalog messages (RFC-0003).

## Limits today

- No console commands and no service provider yet: create the service yourself (above).
- The dry-run cap is kept in process memory, so several app processes count separately.
- No ZIP64: XLSX files are limited to 4 GiB.

## Develop

```bash
npm ci
npm run ci   # Biome → tsc → Vitest with coverage → tsdown
```

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).
