---
"@strutvane/import-export": patch
---

Add the installer, so `node strut add import-export` sets the package up instead of only installing it. It writes `config/import-export.ts` (never overwriting yours) and the job-tables migration under a fixed name, with the tenant column in an app with teams. Tenancy comes from `--tenancy` / `--no-tenancy`, else from `config/tenancy.ts` read as text (framework 0.6's `readAppTenancy` when the app has it); an unclear setting, or an existing migration that disagrees with it, stops the install before anything is written. Re-running it changes nothing. `migrationSource()` also takes the app's tenant column (`{ tenancy, column }`).
