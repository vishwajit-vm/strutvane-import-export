/**
 * The model's class policy on a **team (tenant) table**: the tenant scope (ORM, and RLS on
 * PostgreSQL) keeps other teams out, and the policy narrows further inside the team. Neither widens
 * the other: a policy that allows every row still sees only the current team's rows.
 * The global-table cases are in `policy.test.ts`.
 */
import type { Policy } from '@strutvane/framework'
import type { Actor, PermissionProvider } from '@strutvane/framework/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Access, accessFromPermissions, systemAccess } from '../src/access.ts'
import { defineImportExport, importable } from '../src/config.ts'
import { exportRows } from '../src/export/run.ts'
import { runImport } from '../src/import/run.ts'
import { type ModelPolicies, withModelPolicy } from '../src/policy.ts'
import { collect, sourceOf } from './helpers/bytes.ts'
import { Contact, openDatabase, type TestDatabase } from './helpers/db.ts'
import { OPEN_POLICY, policiesOf } from './helpers/policies.ts'

const TEAM_A = '0193a000-0000-7000-8000-00000000000a'
const TEAM_B = '0193a000-0000-7000-8000-00000000000b'

let db: TestDatabase
beforeAll(async () => {
  db = await openDatabase({ tenancy: true })
  for (const [team, csv] of [
    [TEAM_A, 'name,email,tier\nAda,ada@example.com,free\nCy,cy@example.com,pro\n'],
    [TEAM_B, 'name,email,tier\nBob,bob@example.com,free\n'],
  ] as const) {
    const result = await runImport({
      model: contacts(),
      source: sourceOf(csv),
      access: systemAccess(),
      mode: 'commit',
      tenantId: team,
    })
    expect(result.created).toBeGreaterThan(0)
  }
})
afterAll(async () => db.close())

function contacts() {
  return defineImportExport({
    models: { contacts: importable(Contact, { resourceType: 'contact' }) },
  }).model('contacts')
}

/** A team role's grant: everything on contacts, no row rule (the tenant scope does the rest). */
const grants: PermissionProvider = {
  async can() {
    return { allowed: true, reason: 'allow:role' }
  },
  async filterFor() {
    return { op: 'true' }
  },
}

const member: Actor = { id: 'm1', type: 'user', roles: ['member'], tenantId: TEAM_A, attrs: {} }

async function names(policies: ModelPolicies): Promise<string[]> {
  const access: Access = await withModelPolicy(
    await accessFromPermissions(grants, member, 'contact'),
    Contact,
    policies,
  )
  const csv = await collect(
    exportRows({
      model: contacts(),
      access,
      format: 'csv',
      columns: ['name'],
      bom: false,
      tenantId: TEAM_A,
    }),
  )
  return csv.toString('utf8').trim().split('\r\n').slice(1)
}

describe('a team table', () => {
  it('an open policy still sees only the current team', async () => {
    expect(await names(policiesOf({ Contact: OPEN_POLICY }))).toEqual(['Ada', 'Cy'])
  })

  it('the policy narrows inside the team', async () => {
    const freeOnly: Policy<unknown> = {
      viewAny: () => true,
      view: () => true,
      viewScope: () => [{ column: 'tier', equals: 'free' }],
    }
    expect(await names(policiesOf({ Contact: freeOnly }))).toEqual(['Ada'])
  })

  it('no policy: nothing, even inside the team', async () => {
    const access = await withModelPolicy(
      await accessFromPermissions(grants, member, 'contact'),
      Contact,
      policiesOf({}),
    )
    expect(access.kind === 'actor' && access.can.export).toBe(false)
  })
})
