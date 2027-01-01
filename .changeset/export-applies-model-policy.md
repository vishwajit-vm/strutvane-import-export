---
"@strutvane/import-export": minor
---

Imports and exports now apply the model's own class policy on top of the caller's permissions, the same rules the model's CRUD API uses: `viewAny` must allow an export, `viewScope` and `view(user, row)` decide which rows are exported (and which rows an upsert may match), `readableFields` limits columns, and `create` / `update` decide each written row. After each write the stored row must still pass `view` (and `update`), or it is rolled back; an upsert never matches a row `view` refuses; a reference to a model registered in the config, or named in the new `referenceModels` option, must pass that model's policy `view`; and inspect, mappings and download check the policy too. The permission stays necessary; the policy only narrows it. A model without a policy can no longer be imported or exported by a user (deny by default); `systemAccess()` is unchanged.

The service finds each policy in the running app's `PolicyRegistry`, or in the new `policies` option. `exportRows` and `runImport` refuse a user's access that didn't go through the new `withModelPolicy()` (`policy_required`). New error codes: `policy_required`, `invalid_policy`. The installer's config comment now says how access is decided, and the README warns about tables without a tenant column.
