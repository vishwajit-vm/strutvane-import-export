# @strutvane/import-export

## 0.2.1

### Patch Changes

- 9066d92: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.2.0

### Minor Changes

- 041a59d: Imports and exports now apply the model's own class policy on top of the caller's permissions, the same rules the model's CRUD API uses: `viewAny` must allow an export, `viewScope` and `view(user, row)` decide which rows are exported (and which rows an upsert may match), `readableFields` limits columns, and `create` / `update` decide each written row. After each write the stored row must still pass `view` (and `update`), or it is rolled back; an upsert never matches a row `view` refuses; a reference to a model registered in the config, or named in the new `referenceModels` option, must pass that model's policy `view`; and inspect, mappings and download check the policy too. The permission stays necessary; the policy only narrows it. A model without a policy can no longer be imported or exported by a user (deny by default); `systemAccess()` is unchanged.
  
  The service finds each policy in the running app's `PolicyRegistry`, or in the new `policies` option. `exportRows` and `runImport` refuse a user's access that didn't go through the new `withModelPolicy()` (`policy_required`). New error codes: `policy_required`, `invalid_policy`. The installer's config comment now says how access is decided, and the README warns about tables without a tenant column.

### Patch Changes

- 104dad4: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- 04b8f4f: Add the installer, so `node strut add import-export` sets the package up instead of only installing it. It writes `config/import-export.ts` (never overwriting yours) and the job-tables migration under a fixed name, with the tenant column in an app with teams. Tenancy comes from `--tenancy` / `--no-tenancy`, else from `config/tenancy.ts` read as text (framework 0.6's `readAppTenancy` when the app has it); an unclear setting, or an existing migration that disagrees with it, stops the install before anything is written. Re-running it changes nothing. `migrationSource()` also takes the app's tenant column (`{ tenancy, column }`).

## 0.1.1

### Patch Changes

- f08c45a: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.4.0 || ^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.0

### Minor Changes

- b401f8c: Exports follow their own permission and the caller's field rules; reference checks follow the
  referenced resource's view rules.
  
  - `accessFromPermissions` decides `can.export` from `<resource>.export` (and some visible rows),
    not from `view`; a provider without an `export` rule denies it. The `export` row filter applies
    together with `view`.
  - Field rules: readable fields come from `PermissionProvider.filterableFields`, writable ones from
    an optional `writableFields` on the provider (`FieldPermissions`). Export columns, export `where`
    keys and upsert keys must be readable; import mapping targets must be writable when write rules
    exist. Anything else gets the same answer as a column that does not exist (`unknown_column`,
    `invalid_upsert_key`). Default export columns leave unreadable fields out. New helpers
    `columnsFor`, `mayRead`; `actorAccess` takes field rules as a fourth argument; `exportColumns`
    takes the access as a third argument.
  - Reference checks on import use the referenced resource's `view` filter
    (`AccessFilters.referenceView`, `ImportableOptions.referenceTypes`), so an id the caller can't
    see answers exactly like a missing one, in dry runs and real runs.
  - Dry runs are capped per actor (`maxDryRunsPerHour`, default 30; new code `too_many_dry_runs`,
    429). System access is not capped.
  - Every export emits an audit event (the framework's `AuditEvent` plus columns, filter names,
    format, rows and outcome, refused exports included): `onAudit` on the service or engine, or the
    framework logger by default (`auditToLogger`).
  - The formula guard also catches leading whitespace (spaces, no-break and zero-width spaces)
    before `=` `+` `-` `@`, and full-width triggers.
  - New root entry `src/index.ts`. The `./commands` and `./installer` entries are left out of the
    build until those modules exist.
- First release: CSV and Excel (XLSX) import and export for Strutvane models. `defineImportExport` / `importable` register models; `createImportExport` gives the service (upload, inspect, dry run, start, resume, saved mappings, export, download). Imports map columns automatically or explicitly, validate and coerce every row with per-row reports, run in chunked transactions (`skip`) or one transaction (`rollback`), resume after an interruption, and upsert by key. Exports page by key with bounded memory and formula-safe cells. CSV, XLSX, XML and ZIP are read and written by the package's own streaming code with size, row, column and zip-bomb limits, and no runtime dependencies besides the framework. The caller's permissions apply to rows, fields and references; tenant, hidden and secret columns are never imported or exported. The `install:import-export` installer and console commands are not included yet; see the README.

### Patch Changes

- Row writes the ORM refuses with its typed constraint errors (`UniqueViolationError`, `ReferenceViolationError`, `ValueViolationError`, new in framework 0.2.0-next.6) become row issues (`unique`, `invalid_reference`, `invalid`) on the import's own column, instead of aborting the import.
- Plain 0.x release (no `-next` tag). `@strutvane/framework` is a peer at `^0.4.0 || ^0.5.0` (the 0.4 and 0.5 release lines; `strutvane.compat` is the same, so the 0.4 and 0.5 CLIs accept the package), and the package is built and tested against framework 0.5.0.
