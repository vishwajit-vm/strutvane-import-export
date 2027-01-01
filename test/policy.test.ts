/**
 * The model's class policy narrows every actor's import and export (the whole class, on a real
 * database): the PermissionProvider's grant stays necessary, and the policy decides which rows,
 * fields and writes are allowed on top of it, exactly like the model's CRUD API.
 *
 * The grants here are deliberately wide (`contact.*` with no row rule, as a role grant is on a
 * table without a tenant column), so every narrowing below comes from the policy alone:
 * - a global table shared by teams (branches): a branch role sees only its branch's rows;
 * - `viewScope` narrows the SQL, and `view(user, row)` re-checks each row;
 * - a policy that refuses (`viewAny`, `before`) and a model without a policy deny;
 * - a portal user reads only their own rows, can't match or update anyone else's;
 * - `readableFields`, `create` and `update` apply; malformed rules fail closed;
 * - the engines refuse an actor's access that skipped the policy.
 * The same rules on a team (tenant) table are in `policy-team.test.ts`.
 */
import { createMemoryDisk, createStorageManager, type Policy } from '@strutvane/framework'
import type {
  Actor,
  Decision,
  PermissionProvider,
  QueryFilter,
} from '@strutvane/framework/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Access, accessFromPermissions, actorAccess, systemAccess } from '../src/access.ts'
import { defineImportExport, importable } from '../src/config.ts'
import { isImportExportError } from '../src/errors.ts'
import { exportRows } from '../src/export/run.ts'
import { type ImportResult, runImport } from '../src/import/run.ts'
import { type ModelPolicies, withModelPolicy } from '../src/policy.ts'
import { createImportExport } from '../src/service.ts'
import { collect, sourceOf } from './helpers/bytes.ts'
import { Company, Contact, openDatabase, type TestDatabase } from './helpers/db.ts'
import { OPEN_POLICY, policiesOf } from './helpers/policies.ts'

let db: TestDatabase
beforeAll(async () => {
  db = await openDatabase({ tenancy: false })
})
afterAll(async () => db.close())

/** The two branches (companies) and who works at each. */
let north = 0
let south = 0
beforeEach(async () => {
  for (const contact of await Contact.query().get()) await contact.forceDelete()
  for (const company of await Company.query().get()) await company.forceDelete()
  const make = async (name: string): Promise<number> => {
    const company = Company.make()
    company.fill({ name })
    await company.save()
    return Number(Reflect.get(company, 'id'))
  }
  north = await make('North')
  south = await make('South')
  const result = await runImport({
    model: contacts(),
    source: sourceOf(
      `name,email,tier,company_id\nAda,ada@example.com,free,${north}\nBob,bob@example.com,pro,${south}\nCy,cy@example.com,pro,${north}\n`,
    ),
    access: systemAccess(),
    mode: 'commit',
  })
  expect(result.created).toBe(3)
})

function contacts() {
  return defineImportExport({
    models: {
      contacts: importable(Contact, {
        resourceType: 'contact',
        referenceTypes: { companies: 'company' },
      }),
    },
  }).model('contacts')
}

const TRUE: QueryFilter = { op: 'true' }

/** A role grant with no row rule: everything on contacts (and companies), every row. */
function wideGrants(except: readonly string[] = []): PermissionProvider {
  const granted = (permission: string): boolean =>
    !except.includes(permission) && /^(contact|company)\./.test(permission)
  return {
    async can(_actor, permission): Promise<Decision> {
      return granted(permission)
        ? { allowed: true, reason: 'allow:role' }
        : { allowed: false, reason: 'default-deny' }
    },
    async filterFor(_actor, permission) {
      return granted(permission) ? TRUE : { op: 'false' }
    },
  }
}

function staff(branch: number): Actor {
  return { id: `staff-${branch}`, type: 'user', roles: ['receptionist'], attrs: { branch } }
}

const portal: Actor = {
  id: 'portal-ada',
  type: 'user',
  roles: ['patient'],
  attrs: { email: 'ada@example.com' },
}

interface Row {
  readonly company_id?: unknown
  readonly email?: unknown
  readonly tier?: unknown
}

/** Rows of the actor's branch only (a global table shared by branches). */
class BranchPolicy implements Policy<Row> {
  viewAny(user: Actor | null): boolean {
    return user !== null
  }
  viewScope(user: Actor | null) {
    return [{ column: 'company_id', equals: Number(user?.attrs['branch']) }]
  }
  view(user: Actor | null, row: Row): boolean {
    return user !== null && row.company_id === user.attrs['branch']
  }
  create(user: Actor | null): boolean {
    return user !== null
  }
  update(user: Actor | null, row: Row): boolean {
    return this.view(user, row)
  }
}

/** A patient-portal user reads and updates only their own record, and creates none. */
class OwnRowsPolicy implements Policy<Row> {
  viewAny(user: Actor | null): boolean {
    return user !== null
  }
  viewScope(user: Actor | null) {
    return [{ column: 'email', equals: String(user?.attrs['email']) }]
  }
  view(user: Actor | null, row: Row): boolean {
    return user !== null && row.email === user.attrs['email']
  }
  update(user: Actor | null, row: Row): boolean {
    return this.view(user, row)
  }
}

async function accessFor(
  actor: Actor,
  policies: ModelPolicies,
  grants: PermissionProvider = wideGrants(),
): Promise<Access> {
  return withModelPolicy(await accessFromPermissions(grants, actor, 'contact'), Contact, policies)
}

async function exportedNames(access: Access, where?: Record<string, string | number>) {
  const csv = await collect(
    exportRows({
      model: contacts(),
      access,
      format: 'csv',
      columns: ['name'],
      bom: false,
      ...(where === undefined ? {} : { where }),
    }),
  )
  return csv.toString('utf8').trim().split('\r\n').slice(1)
}

async function refusal(work: () => unknown): Promise<string> {
  try {
    await work()
  } catch (error) {
    if (isImportExportError(error)) return error.code
    throw error
  }
  throw new Error('expected a refusal')
}

const issues = (result: ImportResult) =>
  result.failures.map((f) => [f.row, ...f.issues.map((i) => `${i.field}:${i.code}`)])

describe('a global table shared by branches', () => {
  const policies = policiesOf({ Contact: new BranchPolicy() })

  it("a branch role exports only its branch's rows, though its grant has no row rule", async () => {
    expect(await exportedNames(await accessFor(staff(north), policies))).toEqual(['Ada', 'Cy'])
    expect(await exportedNames(await accessFor(staff(south), policies))).toEqual(['Bob'])
  })

  it('an export filter cannot reach past the policy', async () => {
    const access = await accessFor(staff(north), policies)
    expect(await exportedNames(access, { company_id: south })).toEqual([])
  })

  it('the service applies the policy itself, and counts only the exported rows', async () => {
    const storage = createStorageManager({
      default: 'local',
      disks: [createMemoryDisk({ name: 'local' })],
    })
    const service = createImportExport({
      config: defineImportExport({
        models: { contacts: importable(Contact, { resourceType: 'contact' }) },
      }),
      storage,
      policies,
    })
    const grants = await accessFromPermissions(wideGrants(), staff(south), 'contact')
    const job = await service.export({ access: grants, model: 'contacts', format: 'csv' })
    expect(job.rowCount).toBe(1)
  })

  it('system access (the CLI) is trusted and not narrowed', async () => {
    expect(await exportedNames(systemAccess())).toEqual(['Ada', 'Bob', 'Cy'])
  })
})

describe('viewScope narrows, view re-checks each row', () => {
  it('a viewScope that narrows limits the SQL', async () => {
    const policy = {
      viewAny: () => true,
      view: () => true,
      viewScope: () => [{ column: 'tier', equals: 'pro' }],
    }
    const access = await accessFor(staff(north), policiesOf({ Contact: policy }))
    expect(await exportedNames(access)).toEqual(['Bob', 'Cy'])
  })

  it('a view stricter than its viewScope still drops the rows it refuses', async () => {
    const policy = {
      viewAny: () => true,
      viewScope: () => true,
      view: (_user: Actor | null, row: Row) => row.tier === 'free',
    }
    const access = await accessFor(staff(north), policiesOf({ Contact: policy }))
    expect(await exportedNames(access)).toEqual(['Ada'])
  })

  it('without a viewScope every row is checked by view', async () => {
    const policy = {
      viewAny: () => true,
      view: (_user: Actor | null, row: Row) => row.tier === 'pro',
    }
    const access = await accessFor(staff(north), policiesOf({ Contact: policy }))
    expect(await exportedNames(access)).toEqual(['Bob', 'Cy'])
  })

  it('without view or viewScope no row is exported', async () => {
    const access = await accessFor(staff(north), policiesOf({ Contact: { viewAny: () => true } }))
    expect(await exportedNames(access)).toEqual([])
  })

  it('before() decides for every row', async () => {
    const admin = { before: () => true }
    expect(
      await exportedNames(await accessFor(staff(north), policiesOf({ Contact: admin }))),
    ).toEqual(['Ada', 'Bob', 'Cy'])
  })
})

describe('a policy that refuses, or no policy, denies', () => {
  it('viewAny refused: no export, whatever the grant', async () => {
    const policy = { viewAny: () => false, viewScope: () => true, view: () => true }
    const access = await accessFor(staff(north), policiesOf({ Contact: policy }))
    expect(await refusal(() => exportRows({ model: contacts(), access, format: 'csv' }))).toBe(
      'import_export_forbidden',
    )
  })

  it('before() returning false refuses export and import', async () => {
    const access = await accessFor(staff(north), policiesOf({ Contact: { before: () => false } }))
    expect(access.kind === 'actor' && access.can).toEqual({
      import: false,
      update: false,
      export: false,
    })
  })

  it('a model without a policy gives an actor nothing (deny by default)', async () => {
    const access = await accessFor(staff(north), policiesOf({}))
    expect(access.kind === 'actor' && access.can).toEqual({
      import: false,
      update: false,
      export: false,
    })
    expect(await refusal(() => exportRows({ model: contacts(), access, format: 'csv' }))).toBe(
      'import_export_forbidden',
    )
    expect(
      await refusal(() =>
        runImport({
          model: contacts(),
          source: sourceOf('name,email\nEve,eve@example.com\n'),
          access,
          mode: 'dry-run',
        }),
      ),
    ).toBe('import_export_forbidden')
  })

  it('the grant stays necessary: a policy that allows everything does not replace it', async () => {
    const access = await accessFor(
      staff(north),
      policiesOf({ Contact: OPEN_POLICY }),
      wideGrants(['contact.export']),
    )
    expect(await refusal(() => exportRows({ model: contacts(), access, format: 'csv' }))).toBe(
      'import_export_forbidden',
    )
  })
})

describe('a patient-portal user: own rows only', () => {
  const policies = policiesOf({ Contact: new OwnRowsPolicy() })

  it('exports only their own row', async () => {
    expect(await exportedNames(await accessFor(portal, policies))).toEqual(['Ada'])
  })

  it("can't match or update anyone else's row, and creates nothing", async () => {
    const result = await runImport({
      model: contacts(),
      source: sourceOf('name,email\nAda Lovelace,ada@example.com\nBobby,bob@example.com\n'),
      access: await accessFor(portal, policies),
      mode: 'commit',
      upsertBy: ['email'],
    })
    expect(result.updated).toBe(1)
    // Bob's row is outside the policy's scope: not matched, so it would be a create, which the
    // policy refuses before the database could say the email is taken.
    expect(issues(result)).toEqual([[3, ':forbidden']])
    const names = (
      await Contact.query()
        .orderBy('id' as never)
        .get()
    ).map((c) => Reflect.get(c, 'name'))
    expect(names).toEqual(['Ada Lovelace', 'Bob', 'Cy'])
  })
})

describe('the rest of the policy applies too', () => {
  it('readableFields limits export columns like a missing column', async () => {
    const policy = { ...OPEN_POLICY, readableFields: () => ['id', 'name'] }
    const access = await accessFor(staff(north), policiesOf({ Contact: policy }))
    expect(
      await refusal(() =>
        exportRows({ model: contacts(), access, format: 'csv', columns: ['email'] }),
      ),
    ).toBe('unknown_column')
    expect(
      await refusal(() =>
        exportRows({ model: contacts(), access, format: 'csv', where: { email: 'x' } }),
      ),
    ).toBe('unknown_column')
  })

  it('update(user, row) is asked for each updated row', async () => {
    const policies = policiesOf({ Contact: new BranchPolicy() })
    const result = await runImport({
      model: contacts(),
      source: sourceOf('name,email\nAda 2,ada@example.com\nBob 2,bob@example.com\n'),
      access: await accessFor(staff(north), policies),
      mode: 'dry-run',
      upsertBy: ['email'],
    })
    // Bob is in the other branch: not visible, so not matched, and his email is taken.
    expect(result.updated).toBe(1)
    expect(issues(result)).toEqual([[3, 'email:unique']])
  })

  it('an update the policy refuses on a visible row is forbidden', async () => {
    const policy = {
      ...OPEN_POLICY,
      update: (_user: Actor | null, row: Row) => row.tier === 'free',
    }
    const result = await runImport({
      model: contacts(),
      source: sourceOf('name,email\nAda 2,ada@example.com\nCy 2,cy@example.com\n'),
      access: await accessFor(staff(north), policiesOf({ Contact: policy })),
      mode: 'commit',
      upsertBy: ['email'],
    })
    expect(result.updated).toBe(1)
    expect(issues(result)).toEqual([[3, ':forbidden']])
  })

  it('a malformed viewScope or readableFields fails closed', async () => {
    const badScope = { viewAny: () => true, viewScope: () => [{ column: 'tier' }] }
    expect(
      await refusal(() => accessFor(staff(north), policiesOf({ Contact: badScope as never }))),
    ).toBe('invalid_policy')
    const badFields = { ...OPEN_POLICY, readableFields: () => 'name' }
    expect(
      await refusal(() => accessFor(staff(north), policiesOf({ Contact: badFields as never }))),
    ).toBe('invalid_policy')
  })
})

describe('the policy cannot be skipped', () => {
  it('the engines refuse an actor access without the policy', async () => {
    const grants = await accessFromPermissions(wideGrants(), staff(north), 'contact')
    expect(
      await refusal(() => exportRows({ model: contacts(), access: grants, format: 'csv' })),
    ).toBe('policy_required')
    const manual = actorAccess(staff(north), { import: true, update: true, export: true })
    expect(
      await refusal(() =>
        runImport({
          model: contacts(),
          source: sourceOf('name,email\nEve,eve@example.com\n'),
          access: manual,
          mode: 'dry-run',
        }),
      ),
    ).toBe('policy_required')
  })

  it("an access prepared for another model can't be reused", async () => {
    const policies = policiesOf({ Company: OPEN_POLICY, Contact: OPEN_POLICY })
    const forCompany = await withModelPolicy(
      await accessFromPermissions(wideGrants(), staff(north), 'contact'),
      Company,
      policies,
    )
    expect(
      await refusal(() => exportRows({ model: contacts(), access: forCompany, format: 'csv' })),
    ).toBe('policy_required')
    expect(await refusal(() => withModelPolicy(forCompany, Contact, policies))).toBe(
      'policy_required',
    )
  })

  it('without a policy source (no running app, none passed) an actor is refused', async () => {
    const grants = await accessFromPermissions(wideGrants(), staff(north), 'contact')
    expect(await refusal(() => withModelPolicy(grants, Contact))).toBe('policy_required')
    const service = createImportExport({
      config: defineImportExport({
        models: { contacts: importable(Contact, { resourceType: 'contact' }) },
      }),
      storage: createStorageManager({
        default: 'local',
        disks: [createMemoryDisk({ name: 'local' })],
      }),
    })
    expect(
      await refusal(() => service.export({ access: grants, model: 'contacts', format: 'csv' })),
    ).toBe('policy_required')
    // System access needs no policy.
    const job = await service.export({ access: systemAccess(), model: 'contacts', format: 'csv' })
    expect(job.rowCount).toBe(3)
  })
})

describe('every viewScope form, combined with the grants', () => {
  const scoped = (viewScope: () => unknown) =>
    policiesOf({ Contact: { viewAny: () => true, view: () => true, viewScope } as never })

  it('anyOf ORs its members; an empty anyOf and false match nothing', async () => {
    const either = scoped(() => [
      {
        anyOf: [
          { column: 'name', equals: 'Ada' },
          { column: 'name', equals: 'Bob' },
        ],
      },
    ])
    expect(await exportedNames(await accessFor(staff(north), either))).toEqual(['Ada', 'Bob'])
    expect(
      await exportedNames(
        await accessFor(
          staff(north),
          scoped(() => [{ anyOf: [] }]),
        ),
      ),
    ).toEqual([])
    expect(
      await exportedNames(
        await accessFor(
          staff(north),
          scoped(() => false),
        ),
      ),
    ).toEqual([])
  })

  it('equals null matches empty values', async () => {
    const noScore = scoped(() => [{ column: 'score', equals: null }])
    expect(await exportedNames(await accessFor(staff(north), noScore))).toEqual([
      'Ada',
      'Bob',
      'Cy',
    ])
  })

  it('anything but true, false or a list of constraints fails closed', async () => {
    for (const answer of ['all', [{ column: 'name', equals: { $ne: 1 } }], [null]])
      expect(
        await refusal(() =>
          accessFor(
            staff(north),
            scoped(() => answer),
          ),
        ),
      ).toBe('invalid_policy')
  })

  it("the provider's row filter and fields still apply under the policy", async () => {
    const grants: PermissionProvider = {
      ...wideGrants(),
      async filterFor(_actor, permission) {
        return permission === 'contact.view' ? { op: 'eq', field: 'tier', value: 'pro' } : TRUE
      },
      async filterableFields() {
        return new Set(['id', 'name', 'email'])
      },
    }
    const policy = Object.assign(new BranchPolicy(), {
      readableFields: () => ['id', 'name', 'tier'],
    })
    const access = await withModelPolicy(
      await accessFromPermissions(grants, staff(north), 'contact'),
      Contact,
      policiesOf({ Contact: policy }),
    )
    // Pro rows (provider) of the north branch (policy): Cy only.
    expect(await exportedNames(access)).toEqual(['Cy'])
    // Readable under both: id and name, not email (policy) nor tier (provider).
    expect(access.kind === 'actor' && [...(access.fields.read ?? [])]).toEqual(['id', 'name'])
  })
})

describe('an import keeps every written row inside the policy', () => {
  const policies = policiesOf({ Contact: new BranchPolicy() })
  const names = async () =>
    (
      await Contact.query()
        .orderBy('id' as never)
        .get()
    ).map((c) => Reflect.get(c, 'name'))

  it('a row created for another branch is refused and rolled back', async () => {
    for (const mode of ['dry-run', 'commit'] as const) {
      const result = await runImport({
        model: contacts(),
        source: sourceOf(
          `name,email,company_id\nNia,nia@example.com,${north}\nSam,sam@example.com,${south}\n`,
        ),
        access: await accessFor(staff(north), policies),
        mode,
      })
      expect(issues(result)).toEqual([[3, ':forbidden']])
    }
    expect(await names()).toEqual(['Ada', 'Bob', 'Cy', 'Nia'])
  })

  it('an update that moves a row to another branch is refused and rolled back', async () => {
    const result = await runImport({
      model: contacts(),
      source: sourceOf(`name,email,company_id\nAda,ada@example.com,${south}\n`),
      access: await accessFor(staff(north), policies),
      mode: 'commit',
      upsertBy: ['email'],
    })
    expect(issues(result)).toEqual([[2, ':forbidden']])
    const ada = await Contact.query()
      .where('email' as never, 'ada@example.com' as never)
      .first()
    expect(Reflect.get(ada ?? {}, 'company_id')).toBe(north)
  })

  it('without a viewScope, an upsert never matches a row view() refuses', async () => {
    const policy = {
      viewAny: () => true,
      view: (_user: Actor | null, row: Row) => row.tier === 'free',
      create: () => true,
      update: () => true,
    }
    const result = await runImport({
      model: contacts(),
      source: sourceOf('name,email,tier\nBobby,bob@example.com,free\n'),
      access: await accessFor(staff(north), policiesOf({ Contact: policy })),
      mode: 'dry-run',
      upsertBy: ['email'],
    })
    // Bob (pro) is invisible: not matched, so it is a create and the unique index refuses it.
    expect(result.updated).toBe(0)
    expect(issues(result)).toEqual([[2, 'email:unique']])
  })

  it('a before() that answers anything but true or false allows no row', async () => {
    const odd = {
      before: (_user: Actor | null, ability: string) => (ability === 'view' ? 1 : undefined),
      viewAny: () => true,
    } as never
    expect(
      await exportedNames(await accessFor(staff(north), policiesOf({ Contact: odd }))),
    ).toEqual([])
  })
})

describe("references go through the referenced model's policy", () => {
  /** Companies registered too, so their class (and policy) is known. */
  const withCompanies = () =>
    defineImportExport({
      models: {
        companies: importable(Company, { resourceType: 'company' }),
        contacts: importable(Contact, { resourceType: 'contact' }),
      },
    }).model('contacts')
  const northOnly = {
    viewAny: () => true,
    view: (_u: Actor | null, c: { name?: unknown }) => c.name === 'North',
  }

  it('a company the policy hides is not found, like a missing one', async () => {
    const result = await runImport({
      model: withCompanies(),
      source: sourceOf(
        `name,email,company_id\nNia,nia@example.com,${north}\nSam,sam@example.com,${south}\nMo,mo@example.com,999999\n`,
      ),
      access: await accessFor(
        staff(north),
        policiesOf({ Contact: OPEN_POLICY, Company: northOnly }),
      ),
      mode: 'dry-run',
    })
    expect(issues(result)).toEqual([
      [3, 'company_id:invalid_reference'],
      [4, 'company_id:invalid_reference'],
    ])
  })

  it('a referenced model given in referenceModels uses its policy too', async () => {
    const given = defineImportExport({
      models: {
        contacts: importable(Contact, {
          resourceType: 'contact',
          referenceTypes: { companies: 'company' },
          referenceModels: { companies: Company },
        }),
      },
    }).model('contacts')
    const result = await runImport({
      model: given,
      source: sourceOf(
        `name,email,company_id\nNia,nia@example.com,${north}\nSam,sam@example.com,${south}\n`,
      ),
      access: await accessFor(
        staff(north),
        policiesOf({ Contact: OPEN_POLICY, Company: northOnly }),
      ),
      mode: 'dry-run',
    })
    expect(issues(result)).toEqual([[3, 'company_id:invalid_reference']])
    expect(() =>
      defineImportExport({
        models: { contacts: importable(Contact, { referenceModels: { firms: Company } }) },
      }),
    ).toThrow(/referenceModels\.firms/)
  })

  it('a referenced model without a policy allows no reference', async () => {
    const result = await runImport({
      model: withCompanies(),
      source: sourceOf(`name,email,company_id\nNia,nia@example.com,${north}\n`),
      access: await accessFor(staff(north), policiesOf({ Contact: OPEN_POLICY })),
      mode: 'dry-run',
    })
    expect(issues(result)).toEqual([[2, 'company_id:invalid_reference']])
  })

  it('an actor the policy refuses learns nothing from references', async () => {
    const noCreate = { ...OPEN_POLICY, create: () => false }
    const result = await runImport({
      model: withCompanies(),
      source: sourceOf(
        `name,email,company_id\nNia,nia@example.com,${north}\nMo,mo@example.com,999999\n`,
      ),
      access: await accessFor(
        staff(north),
        policiesOf({ Contact: noCreate, Company: OPEN_POLICY }),
      ),
      mode: 'dry-run',
    })
    expect(issues(result)).toEqual([
      [2, ':forbidden'],
      [3, ':forbidden'],
    ])
  })
})

describe('every service call with an actor applies the policy', () => {
  it('inspect, mappings, saveMapping and download are refused without it', async () => {
    const storage = createStorageManager({
      default: 'local',
      disks: [createMemoryDisk({ name: 'local' })],
    })
    const config = defineImportExport({
      models: { contacts: importable(Contact, { resourceType: 'contact' }) },
    })
    let policy: Policy<unknown> = OPEN_POLICY
    const service = createImportExport({
      config,
      storage,
      policies: { discover: async () => policy },
    })
    const access = await accessFromPermissions(wideGrants(), staff(north), 'contact')
    const job = await service.upload(
      'contacts',
      { body: new TextEncoder().encode('name\nX\n') },
      { access },
    )
    const exported = await service.export({ access, model: 'contacts', format: 'csv' })
    policy = { viewAny: () => false }
    for (const call of [
      () => service.inspect(job.id, { access }),
      () => service.mappings('contacts', { access }),
      () => service.saveMapping('contacts', 'm', { name: 'name' }, { access }),
      () => service.download(exported.id, { access }),
    ])
      expect(await refusal(call)).toBe('import_export_forbidden')
  })
})
