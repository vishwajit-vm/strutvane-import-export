# NEXT: import-export v2 (`v2/import-export`)

## 2027-01-01: the installer (`feat/installer`, patch)

- `src/installer.ts` (package.json `strutvane.installer`, export `./installer`, tsdown entry):
  writes `config/import-export.ts` (kept when present) and
  `database/migrations/2026_12_06_000000_create_import_export_tables.ts` (fixed name), with the
  tenant column in a teams app. No provider, routes or `.env` keys (the package has none yet).
  Uninstall changes nothing.
- `src/install/tenancy.ts`: `--tenancy` / `--no-tenancy` win; else framework 0.6's
  `readAppTenancy` when the installed framework exports it; else a local reader with the same
  fail-closed rule (framework 0.4/0.5). Unclear file or a disagreeing migration: refuse before
  writing. Drop the local reader when 0.6 is the floor (framework#151).
- `migrationSource({ tenancy, column })`: the app's tenant column (validated identifier).
- Tests: `test/installer.test.ts` (real devkit `runInstaller`/`checkIdempotent`, fresh app, JSON-
  and plain-key tenancy files, refusals, idempotence, uninstall, sandbox replay) and
  `test/install-tenancy.test.ts` (reader rules, fast-check, framework-reader hand-over).
  Local run: 10 files, 250 tests, coverage 94.98 / 86.86 / 96.44 / 96.92. CI is the evidence (#175).
- Why: the ecosystem nightly (hub `scripts/nightly/`) skips packages without
  `strutvane.installer`, and `node strut add import-export` installed nothing.
- Open *(unverified)*: `import_mappings` declares `unique(['model', 'name'])`; check whether the
  framework adds the tenant column to that index in a teams app, else two teams can't use the
  same mapping name (not changed here).

## 2026-12-13: framework 0.4 or 0.5 (`release/0.1.0`, PR #2)

- Framework 0.5.0 is on npm `latest`, so the package now accepts both lines: peer and
  `strutvane.compat` `^0.4.0 || ^0.5.0`, dev `@strutvane/framework` `0.5.0` (tests run on the newest
  line). CHANGELOG 0.1.0 and README ("Needs": framework 0.4 or 0.5) say so. Version stays `0.1.0`,
  no changeset.
- No source or test change was needed: 0.5.0's changes (admin screens, many-to-many manifest, query
  aggregates, the CSRF Origin check on API writes, `install:<name>`) don't change the query builder,
  model and permission APIs the package uses.
- README: install leads with `node strut add import-export` (it only installs the package, because
  the installer is still not built; the Status row says so).
- Lockfile resolves only from the npm registry; `npm audit --omit=dev --audit-level=high`: 0.
- `npm ci` then `npm run ci` 3x in a row, all exit 0: 8 files, 221 tests, coverage 94.67 /
  86.12–86.26 / 96.26 / 96.7 (the branch figure moves slightly with timing-dependent paths).
- Still not merged: the lead merges once the npm trusted publisher and `RELEASE_ENABLED` are set up.

## 2026-12-12: framework 0.4 support for the 0.1.0 release (`release/0.1.0`, PR #2)

- `@strutvane/framework`: peer and `strutvane.compat` `^0.4.0` (the 0.4 CLI refuses add-ons whose
  `compat` doesn't accept 0.4), dev dependency exactly `0.4.2` (npm `latest`). Lockfile
  regenerated with `npm install`.
- No code change was needed: every subpath used (`.`, `/contracts`, `/core`, `/database`,
  `/schema`) still exists and `tsc` and the tests passed unchanged on 0.4.2. Only docs moved:
  README "Needs" row, the 0.1.0 CHANGELOG bullet (peer `^0.4.0`, tested on 0.4.2), and a stale
  "queues come in framework 0.3" comment in `src/limits.ts`.
- Synced files refreshed from strutvane-tooling `origin/main` (5c2946e) with `sync.mjs --repo
  import-export`: `.npmrc` (unscoped min-release-age excludes, `prefer-online`) and
  `.github/workflows/ci.yml` (the `integration` job; this repo has no `test:integration`, so it
  passes without running anything).
- Then `release.yml` and `.github/scripts/publish-if-new.mjs` re-synced from tooling `main` b6aff20
  (tooling#10: never stage a 0.0.0 placeholder or a main with pending changesets; e58726f). The
  new script's own functions give this repo: version 0.1.0, no pending changesets, tag `latest`, so
  the release run still stages 0.1.0. No Docker-backed tests in this repo.
- Version: **0.1.0** in package.json, with its CHANGELOG entry; no pending changeset.
- **Gate 2026-12-12** (Windows, Node 24, npm 11.19): `npm ci` then `npm run ci`, 3 runs in a row,
  all exit 0: 8 files, 221 passed each; coverage (stmts/branches/funcs/lines) 94.67/86.19/96.26/96.64,
  94.62/86.12/96.26/96.64, 94.67/86.19/96.26/96.7. `check-code-rules`, `check-deps`,
  `check-package` OK. publint/attw left to CI.
- Left: branch coverage is still only ~1 point above 85 %; the lead sets up the npm trusted
  publisher and `RELEASE_ENABLED`, then merges PR #2 (the version is already 0.1.0, so the release
  run stages 0.1.0, not 0.0.0).
- The remote branch had a 2026-12-06 commit (4a6f54f, framework 0.3.1) this worktree lacked: merged
  it in (no force-push), keeping the 0.4 ranges; its lockfile version fix was already in ours.

## 2026-12-06: framework 0.3 (plan item 0.4-6, decision #141)

- `@strutvane/framework` dev `0.3.1` (npm `latest`), peer and `strutvane.compat` `^0.3.0` (README too).
  No source change was needed; the typecheck and tests pass against 0.3.1 (the typed constraint errors
  from next.6 are unchanged). The lockfile's own version (still `0.0.0`) is now `0.1.0`. Version stays
  `0.1.0`.
- `npm ci` then `npm run ci` 3x in a row, all exit 0: 8 files, 221 tests, coverage 94.73-94.78 /
  86.26-86.33 / 96.26 / 96.7.
- Still not merged: the lead merges once the npm trusted publisher and `RELEASE_ENABLED` are set up.

## 2026-12-02: release preparation for `0.1.0` (plain 0.x)

- Merged `origin/main` (copyright holder, TRADEMARKS.md, docs link). Changesets pre mode exited; the
  never-released base was reset so `changeset version` gives **0.1.0**, with a first-release changeset
  describing the whole package.
- `@strutvane/framework`: dev `0.2.0-next.6` (npm `latest` on 2026-12-02), peer and `strutvane.compat`
  `^0.2.0-next.6`. Every subpath used (`.`, `/contracts`, `/core`, `/database`, `/schema`) exists in
  next.6. The range does not accept framework 0.3.x: widen it (and re-test) once 0.3.0 is out.
- README written (it was still the "planned, not built" placeholder): install, setup (config, the job
  tables via `migrationSource()`, the service), use, safety, today's limits (no installer, no console
  commands yet).
- Example credentials in tests carry `// trufflehog:ignore`.
- Gate (2026-12-02) first found 3 import tests failing on framework next.6: the ORM now throws typed constraint errors (`UniqueViolationError` …) that `rowIssues` did not know, so the import aborted. Fixed in `src/import/run.ts` (+ `test/row-issues.test.ts`). Then `npm ci` + `npm run ci` 3x in a row, all exit 0: 8 files, 221 tests, coverage 94.73 / 86.26 / 96.26 / 96.7.
- PR to `main` from the single-commit branch `release/0.1.0`; not merged (the lead merges after the npm
  trusted publisher and `RELEASE_ENABLED` are set).

## 2026-11-27: export permission, field rules, reference visibility (committed in b401f8c)

Paused 2026-11-27 at the coordinator's request: all work below is complete and saved; no test run or container is active.

Left as uncommitted files on purpose (the project lead's instruction for the day: no commit, no
push; the active git identity was not the personal one). Commit them with the personal identity.

### Done
- **Export is its own permission.** `accessFromPermissions` decides `can.export` from
  `<resource>.export` (deny when the provider has no rule) and requires some `view` rows too; the
  `export` row filter is applied together with `view` on every page (`src/export/run.ts`).
- **Field rules** (`src/access.ts`): `Access` (actor) now carries `fields: { read?, write? }`.
  `read` = `PermissionProvider.filterableFields(actor, type)`; `write` = an optional
  `writableFields` on the provider (`FieldPermissions`; `@strutvane/auth` policies have
  `writableFields` but its provider does not expose it yet). `columnsFor(columns, access)` narrows
  exportable to readable and importable to writable. Used for: export columns (explicit → 
  `unknown_column`; defaults silently drop unreadable fields), export `where` keys
  (`unknown_column`), import mapping targets (same answer as a missing column), upsert keys
  (must be readable → `invalid_upsert_key`, same as missing), the inspect screen and saved mappings.
  `actorAccess(actor, can, filters, fields)` takes field rules as a 4th argument.
- **Reference checks** (`src/import/run.ts`) use the referenced resource's `view` filter
  (`AccessFilters.referenceView`, cached per type). Type = `ImportableOptions.referenceTypes[table]`,
  else the registered model for that table, else the table name. An actor access without
  `referenceView` treats every reference as not found (fail closed). Missing and not-visible ids
  give the same `invalid_reference`, dry run and real run alike.
- **Dry-run cap per actor** in the service: `maxDryRunsPerHour` (default 30, sliding hour, per
  tenant + actor, injectable `now`); new code `too_many_dry_runs` (429) with catalog messages.
  System access is not capped.
- **Audit** (`src/audit.ts`): every export emits one `ExportAuditEvent` (the framework's
  `AuditEvent` + model, format, columns, filter **names** only, rows, outcome
  completed/failed/stopped/refused). The engine emits for its own runs; the service also audits
  refusals before the engine starts; default sink = `auditToLogger(logger)` when no `onAudit`.
- **Formula guard** (`src/cells.ts`): also catches leading whitespace / NBSP / zero-width before a
  trigger and the full-width triggers; the import side undoes exactly that prefix.
- **Package plumbing so the gate can pass**: devDependency `@strutvane/framework` 0.2.0-next.0
  (never published) → 0.2.0-next.2; `allowScripts` like the sibling repos; lockfile regenerated,
  so plain `npm ci` works. New `src/index.ts` (root exports). `tsdown.config.ts`, `exports` and the
  `strutvane` block no longer list `./commands` / `./installer` (those modules don't exist yet;
  re-add them with `src/commands.ts` and `src/installer.ts`).
- Changeset `.changeset/export-permission-and-field-rules.md` (minor).

### Results (re-run by this session, Windows, Node 24.21, npm 11.19)
- One full `npm run ci` before the 3× series: green, 215 tests / 7 files, coverage
  94.75 / 86.23 / 96.24 / 96.81. The baseline at 10f9717 (before these changes) was **red**:
  no `src/index.ts` for the build, and branch coverage 83.56 % (< 85).
- **Gate 3×** (plain `npm ci` then `npm run ci`, three times in a row): all green, 215 tests /
  7 files each; coverage 94.81/86.3, 94.75/86.16, 94.75/86.23 (stmts/branches); build OK.
  Branch coverage is only ~1 point above the 85 % threshold, so keep adding tests as code grows.
- New tests: `test/field-access.test.ts` (the table: export columns, export `where`, import mapping
  targets, upsert keys × a field hidden by provider rules, one hidden by the model, one missing;
  provider that denies `export`; export row filter; references to a visible, a not-visible and a
  missing company in dry-run and commit; dry-run cap; audit of completed/refused/failed exports),
  `test/cells.test.ts` (formula guard as a class, property test), `test/units.test.ts`.
- `check-code-rules.mjs` and `check-deps.mjs` pass.

### Failures / caveats
- `wherePolicy` on the bare reference model resolves the referenced table's columns from the
  registered schema; a `referenceView` filter that names a column the table doesn't have will
  fail the row (not tested against PostgreSQL RLS; SQLite only).
- The dry-run cap is in-process memory: several app processes each count separately.
- Not run: publint/attw, a `security-reviewer` pass on this diff.

### Next (this change)
1. Commit (personal identity) with the changeset.
2. Ask auth to expose `writableFields` on its PermissionProvider (contract extension in the
   framework: an RFC, since it is a public contract change) so import targets are limited too.
3. Audit downloads of finished exports as well (today only the export itself is audited).

## Done (tested against framework `fix/release-0.2` f658430, a local tarball installed with `--no-save`)
- File layer: streaming CSV parser and writer; DTD-free XML tokenizer (no XXE or entity expansion); ZIP reader with zip-bomb guards and a streaming ZIP writer; XLSX reader and streaming writer. No runtime dependencies besides the framework peer.
- Formula-injection guard on exported text cells (`'` prefix), reversed on import.
- Model layer (`src/model`): importable columns are fillable minus system, tenant, hidden and secret columns (`allowHidden` opts a column in). Exportable columns are everything except hidden, secret and tenant columns.
- Typed coercion with lowercase issue codes and catalog messages (`src/messages.ts`).
- Import engine (`src/import`):
  - automatic or explicit mapping, saved mappings;
  - dry run (real writes, always rolled back);
  - commit with `skip` (per-chunk transactions, row savepoints, resumable) or `rollback` (one transaction);
  - upsert by key or primary key (lookup only);
  - duplicate-key detection within the file;
  - tenant-scoped reference checks;
  - access (`systemAccess`, `actorAccess`, `accessFromPermissions`) with create/update filters re-checked after each write.
- Export engine (`src/export`): keyset paging, bounded memory, view filter, formula-safe cells.
- Job store (`src/jobs.ts`) over the ORM, plus the migration template (`src/migration.ts`).
- Service (`src/service.ts`):
  - upload to storage with size and format checks;
  - inspect, dry run, start, resume (claim token, SHA-256 check);
  - failure records;
  - export to disk, download.
- Tests: csv, xlsx (zip, xml, fuzz), import, service. All of them were green in single-file runs (agent-reported, not re-run as a full gate).

## Next
1. Tenancy suite (`test/tenancy.test.ts`, `openDatabase({ tenancy: true })`): isolation of data, jobs and references between two tenants.
2. Memory-bound test (200k rows through `readRows` + `prepareRow`; a large export) and a CSV edge-case pass (BOM, quoting).
3. `src/commands.ts`:
   - `import <model> <file> [--dry-run] [--mapping] [--upsert-by] [--on-error] [--tenant]`;
   - `export <model> [--format] [--columns] [--output] [--tenant]`;
   - `import:resume`, `import:status`.
   Each command boots the app with `loadApplication(root)` + `app.boot()` + `app.run()` and loads `config/import-export.ts`. Keep the boot step injectable so it can be tested.
4. `src/installer.ts` (`defineInstaller` from `@strutvane/framework/devkit`): writes `config/import-export.ts` and `database/migrations/<stamp>_create_import_export_tables.ts` (with `t.tenant()` when `config/tenancy.ts` is enabled). It must be idempotent.
5. `src/index.ts` exports, README, CHANGELOG, a changeset (minor, pre `next`, so `changeset version` gives 0.2.0-next.0), and the RELEASE-READINESS rows.
6. Full gate `npm run ci` 3× with timeouts. Watch coverage on `src/service.ts` and `src/jobs.ts`.

## Decisions for the project lead
- XLSX is read and written by our own code on `node:zlib` (no ExcelJS or SheetJS: SheetJS on npm has unpatched CVEs, and ExcelJS is stale and carries a heavy dependency tree). There is no ZIP64, so files are limited to 4 GiB.
- The tooling manifest has no `import-export` target yet. The synced files were copied verbatim from `canonical/`; add the target in strutvane-tooling.
- The lockfile has no framework entry until the framework is on npm (same as ui).
