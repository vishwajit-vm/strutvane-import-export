/**
 * What an actor may export, filter on, import into, match on and reference, as a table, against a
 * PermissionProvider that hides one field (`age`), grants `view` but (in one variant) no `export`,
 * and lets the actor see only one company.
 *
 * The rules under test (whole class, not one route):
 * - exporting needs `<resource>.export`; `view` alone is not enough;
 * - a field the actor may not read gets exactly the answer a missing column gets, as an export
 *   column, an export `where` key, an import mapping target and an upsert key;
 * - a referenced id the actor can't see is `invalid_reference`, like a missing one, in a dry run
 *   and a real run;
 * - dry runs are capped per actor; every export is audited (refused ones too).
 */
import { createMemoryDisk, createStorageManager } from '@strutvane/framework'
import type {
  Actor,
  Decision,
  LogFields,
  Logger,
  Permission,
  PermissionProvider,
  QueryFilter,
} from '@strutvane/framework/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type Access,
  actorAccess,
  columnsFor,
  type FieldPermissions,
  accessFromPermissions as grantsFromPermissions,
  mayRead,
  systemAccess,
} from '../src/access.ts'
import { auditToLogger, type ExportAuditEvent, emitAudit, exportAuditEvent } from '../src/audit.ts'
import { defineImportExport, importable } from '../src/config.ts'
import { type ImportExportError, isImportExportError } from '../src/errors.ts'
import { exportRows } from '../src/export/run.ts'
import { type ImportResult, runImport } from '../src/import/run.ts'
import { createImportExport } from '../src/service.ts'
import { all, collect, sourceOf } from './helpers/bytes.ts'
import { Company, Contact, openDatabase, type TestDatabase } from './helpers/db.ts'
import { OPEN_POLICIES, openFor } from './helpers/policies.ts'

/**
 * These suites test the grants, so the model's class policy is open (it narrows nothing here;
 * `policy.test.ts` tests it): an access from the provider, with that open policy applied.
 */
async function accessFromPermissions(
  ...args: Parameters<typeof grantsFromPermissions>
): Promise<Access> {
  return openFor(grantsFromPermissions(...args), Contact)
}

let db: TestDatabase
beforeAll(async () => {
  db = await openDatabase({ tenancy: false })
})
afterAll(async () => db.close())

let visibleCompany = 0
let hiddenCompany = 0
beforeEach(async () => {
  for (const contact of await Contact.query().get()) await contact.forceDelete()
  for (const company of await Company.query().get()) await company.forceDelete()
  const visible = Company.make()
  visible.fill({ name: 'Visible Co' })
  await visible.save()
  const hidden = Company.make()
  hidden.fill({ name: 'Hidden Co' })
  await hidden.save()
  visibleCompany = Number(Reflect.get(visible, 'id'))
  hiddenCompany = Number(Reflect.get(hidden, 'id'))
  await runImport({
    model: contacts(),
    source: sourceOf(
      'name,email,age,tier,internal_note\nAda,ada@example.com,36,free,vip\nBob,bob@example.com,52,pro,late payer\n',
    ),
    access: systemAccess(),
    mode: 'commit',
  })
})

const ACTOR: Actor = { id: 'u1', type: 'user', roles: ['member'], attrs: {} }
const TRUE: QueryFilter = { op: 'true' }
const FALSE: QueryFilter = { op: 'false' }

/**
 * A deny-by-default provider. `rules` maps a permission to its row filter; anything absent is
 * denied. `age` is neither readable nor writable on contacts.
 */
function provider(
  rules: Readonly<Record<string, QueryFilter>>,
  options: { readonly writeRules?: boolean } = {},
): PermissionProvider & FieldPermissions {
  const filterOf = (permission: string): QueryFilter => rules[permission] ?? FALSE
  const contactFields = [
    'id',
    'name',
    'email',
    'balance',
    'score',
    'active',
    'tier',
    'born_on',
    'last_seen_at',
    'meta',
    'external_ref',
    'api_token',
    'company_id',
    'created_at',
    'updated_at',
  ]
  return {
    async can(_actor: Actor | null, action: Permission): Promise<Decision> {
      const allowed = filterOf(action).op === 'true'
      return { allowed, reason: allowed ? 'allow:test' : 'default-deny' }
    },
    async filterFor(_actor, action) {
      return filterOf(action)
    },
    async filterableFields(_actor, type) {
      return new Set(type === 'contact' ? contactFields : ['id', 'name'])
    },
    ...(options.writeRules === false
      ? {}
      : {
          async writableFields(_actor: Actor | null, type: string) {
            return new Set(type === 'contact' ? contactFields : ['name'])
          },
        }),
  }
}

/** Everything allowed on contacts, and only the visible company. */
const FULL = {
  'contact.view': TRUE,
  'contact.export': TRUE,
  'contact.create': TRUE,
  'contact.update': TRUE,
  'company.view': { op: 'eq', field: 'name', value: 'Visible Co' },
} as const satisfies Record<string, QueryFilter>

function contacts(options: Parameters<typeof importable>[1] = {}) {
  return defineImportExport({
    models: {
      contacts: importable(Contact, {
        resourceType: 'contact',
        referenceTypes: { companies: 'company' },
        ...options,
      }),
    },
  }).model('contacts')
}

const actorFull = () => accessFromPermissions(provider(FULL), ACTOR, 'contact')

async function exported(access: Access, options: Partial<Parameters<typeof exportRows>[0]> = {}) {
  const csv = (
    await collect(exportRows({ model: contacts(), access, format: 'csv', bom: false, ...options }))
  ).toString('utf8')
  return csv.trim().split('\r\n')
}

/** The error a call throws (synchronously or not), as code + params. */
async function refusal(work: () => unknown): Promise<{ code: string; params: unknown }> {
  try {
    await work()
  } catch (error) {
    if (!isImportExportError(error)) throw error
    const e: ImportExportError = error
    return { code: e.code, params: e.params }
  }
  throw new Error('expected a refusal')
}

describe('export needs <resource>.export, not view', () => {
  it('view without an export rule: no export (deny by default)', async () => {
    const { 'contact.export': _, ...withoutExport } = FULL
    const access = await accessFromPermissions(provider(withoutExport), ACTOR, 'contact')
    expect(access.kind === 'actor' && access.can).toEqual({
      import: true,
      update: true,
      export: false,
    })
    expect(await refusal(() => exportRows({ model: contacts(), access, format: 'csv' }))).toEqual({
      code: 'import_export_forbidden',
      params: {},
    })
  })

  it('an export rule without view rows: no export either', async () => {
    const access = await accessFromPermissions(
      provider({ ...FULL, 'contact.view': FALSE }),
      ACTOR,
      'contact',
    )
    expect(access.kind === 'actor' && access.can.export).toBe(false)
  })

  it('the export row filter applies on top of the view filter', async () => {
    const access = await accessFromPermissions(
      provider({ ...FULL, 'contact.export': { op: 'eq', field: 'tier', value: 'free' } }),
      ACTOR,
      'contact',
    )
    expect(await exported(access, { columns: ['name'] })).toEqual(['name', 'Ada'])
  })

  it('an anonymous caller is refused before anything is asked', async () => {
    expect(await refusal(() => accessFromPermissions(provider(FULL), null, 'contact'))).toEqual({
      code: 'import_export_forbidden',
      params: {},
    })
  })
})

describe('a field the actor may not read answers like a missing column', () => {
  // age: hidden by the provider's field rules; internal_note: hidden by the model; nope: missing.
  const HIDDEN = ['age', 'internal_note', 'nope'] as const

  const surfaces: ReadonlyArray<
    readonly [string, (access: Access, column: string) => Promise<unknown>]
  > = [
    [
      'export column',
      (access, column) =>
        all(exportRows({ model: contacts(), access, format: 'csv', columns: [column] })),
    ],
    [
      'export where',
      (access, column) =>
        all(
          exportRows({
            model: contacts(),
            access,
            format: 'csv',
            columns: ['name'],
            where: { [column]: 36 },
          }),
        ),
    ],
    [
      'import mapping target',
      (access, column) =>
        runImport({
          model: contacts(),
          source: sourceOf(`name,email,x\nCy,cy@example.com,1\n`),
          access,
          mode: 'dry-run',
          mapping: { name: 'name', email: 'email', x: column },
        }),
    ],
    [
      'upsert key',
      (access, column) =>
        runImport({
          model: contacts(),
          source: sourceOf('name,email\nAda,ada@example.com\n'),
          access,
          mode: 'dry-run',
          upsertBy: [column],
        }),
    ],
  ]

  for (const [surface, attempt] of surfaces) {
    it(`${surface}: hidden-by-rule, hidden-by-model and missing get one answer`, async () => {
      const access = await actorFull()
      const answers = []
      for (const column of HIDDEN) {
        const answer = await refusal(() => attempt(access, column))
        answers.push({ code: answer.code, params: { ...(answer.params as object), column: '?' } })
        expect(JSON.stringify(answer.params)).toContain(column)
      }
      expect(answers[0]).toEqual(answers[1])
      expect(answers[1]).toEqual(answers[2])
      expect(answers[0]?.code).toBe(
        surface === 'upsert key' ? 'invalid_upsert_key' : 'unknown_column',
      )
    })

    it(`${surface}: a readable field still works, and system access is not narrowed`, async () => {
      const access = await actorFull()
      const ok = surface === 'upsert key' ? 'email' : surface === 'export where' ? 'tier' : 'name'
      if (surface === 'export where') {
        const rows = await collect(
          exportRows({
            model: contacts(),
            access,
            format: 'csv',
            columns: ['name'],
            where: { tier: 'pro' },
          }),
        )
        expect(rows.toString('utf8')).toContain('Bob')
      } else if (surface === 'import mapping target') {
        const result = (await runImport({
          model: contacts(),
          source: sourceOf('name,email,x\nCy,cy@example.com,Cyrus\n'),
          access,
          mode: 'dry-run',
          mapping: { name: null, email: 'email', x: ok },
        })) as ImportResult
        expect(result.failed).toBe(0)
      } else {
        await expect(attempt(access, ok)).resolves.toBeDefined()
      }
      // The operator's CLI (system access) can export the field the actor can't read.
      const csv = await exported(systemAccess(), { columns: ['name', 'age'] })
      expect(csv).toEqual(['name,age', 'Ada,36', 'Bob,52'])
    })
  }

  it('default export columns leave the unreadable field out instead of failing', async () => {
    const [heading] = await exported(await actorFull())
    expect(heading?.split(',')).not.toContain('age')
    expect(heading?.split(',')).toContain('email')
    const [systemHeading] = await exported(systemAccess())
    expect(systemHeading?.split(',')).toContain('age')
    // The config's own default columns are narrowed the same way.
    const narrowed = await collect(
      exportRows({
        model: contacts({ exportColumns: ['name', 'age'] }),
        access: await actorFull(),
        format: 'csv',
        bom: false,
      }),
    )
    expect(narrowed.toString('utf8').split('\r\n')[0]).toBe('name')
  })

  it('without write rules, only the read rules narrow (import targets are not limited)', async () => {
    const access = await accessFromPermissions(
      provider(FULL, { writeRules: false }),
      ACTOR,
      'contact',
    )
    expect(access.kind === 'actor' && access.fields.write).toBeUndefined()
    const all = contacts().columns()
    const seen = columnsFor(all, access)
    expect(seen.importable.has('age')).toBe(true)
    expect(seen.exportable.has('age')).toBe(false)
    expect(mayRead(access, 'age')).toBe(false)
    expect(mayRead(systemAccess(), 'age')).toBe(true)
    // ...but `age` still can't be a match key: matching on it would reveal its values.
    expect(
      await refusal(() =>
        runImport({
          model: contacts(),
          source: sourceOf('name,email,age\nAda,ada@example.com,36\n'),
          access,
          mode: 'dry-run',
          upsertBy: ['age'],
        }),
      ),
    ).toEqual({ code: 'invalid_upsert_key', params: { column: 'age' } })
  })

  it('actorAccess without field rules is not narrowed', () => {
    const access = actorAccess(ACTOR, { import: true, update: true, export: true })
    expect(columnsFor(contacts().columns(), access)).toEqual(contacts().columns())
  })
})

describe('reference checks use the referenced resource view filter', () => {
  const csv = () =>
    `name,email,company_id\nVis,vis@example.com,${visibleCompany}\nHid,hid@example.com,${hiddenCompany}\nMissing,missing@example.com,999999\n`
  const issues = (result: ImportResult) =>
    result.failures.map((f) => [f.row, ...f.issues.map((i) => `${i.field}:${i.code}`)])

  for (const mode of ['dry-run', 'commit'] as const) {
    it(`${mode}: a company the actor can't see answers exactly like a missing one`, async () => {
      const result = await runImport({
        model: contacts(),
        source: sourceOf(csv()),
        access: await actorFull(),
        mode,
      })
      expect(issues(result)).toEqual([
        [3, 'company_id:invalid_reference'],
        [4, 'company_id:invalid_reference'],
      ])
      expect(result.failures[0]?.issues).toEqual(result.failures[1]?.issues.map((i) => ({ ...i })))
    })
  }

  it('system access sees every company; an actor without a reference filter sees none', async () => {
    const system = await runImport({
      model: contacts(),
      source: sourceOf(csv()),
      access: systemAccess(),
      mode: 'dry-run',
    })
    expect(issues(system)).toEqual([[4, 'company_id:invalid_reference']])
    const manual = await runImport({
      model: contacts(),
      source: sourceOf(csv()),
      access: await openFor(
        actorAccess(ACTOR, { import: true, update: true, export: true }),
        Contact,
      ),
      mode: 'dry-run',
    })
    expect(issues(manual)).toEqual([
      [2, 'company_id:invalid_reference'],
      [3, 'company_id:invalid_reference'],
      [4, 'company_id:invalid_reference'],
    ])
    const denied = await runImport({
      model: contacts(),
      source: sourceOf(csv()),
      access: await accessFromPermissions(
        provider({ ...FULL, 'company.view': FALSE }),
        ACTOR,
        'contact',
      ),
      mode: 'dry-run',
    })
    expect(denied.failed).toBe(3)
  })

  it('the referenced type comes from referenceTypes, else the registered model, else the table', () => {
    const config = defineImportExport({
      models: {
        firms: importable(Company, { resourceType: 'firm' }),
        contacts: importable(Contact, { referenceTypes: { other: 'thing' } }),
      },
    })
    const model = config.model('contacts')
    expect(model.referenceType('companies')).toBe('firm')
    expect(model.referenceType('other')).toBe('thing')
    expect(model.referenceType('unknown_table')).toBe('unknown_table')
    expect(config.model('firms').referenceType('companies')).toBe('firm')
  })
})

describe('the service: dry-run cap and export audit', () => {
  function setup(maxDryRunsPerHour?: number) {
    const disk = createMemoryDisk({ name: 'local' })
    const storage = createStorageManager({ default: 'local', disks: [disk] })
    const config = defineImportExport({
      ...(maxDryRunsPerHour === undefined ? {} : { maxDryRunsPerHour }),
      models: {
        contacts: importable(Contact, {
          resourceType: 'contact',
          referenceTypes: { companies: 'company' },
        }),
      },
    })
    const events: ExportAuditEvent[] = []
    let now = Date.parse('2026-11-27T10:00:00.000Z')
    const service = createImportExport({
      config,
      storage,
      onAudit: (event) => events.push(event),
      now: () => now,
      policies: OPEN_POLICIES,
    })
    return {
      service,
      events,
      advance: (ms: number) => {
        now += ms
      },
    }
  }
  const file = { body: new TextEncoder().encode('name,email\nCy,cy@example.com\n') }

  it('caps dry runs per actor and hour; other actors and system access have their own allowance', async () => {
    const { service, advance } = setup(2)
    const access = await actorFull()
    const job = await service.upload('contacts', file, { access })
    await service.dryRun(job.id, { access })
    await service.dryRun(job.id, { access })
    expect(await refusal(() => service.dryRun(job.id, { access }))).toEqual({
      code: 'too_many_dry_runs',
      params: { max: 2 },
    })
    // Another actor is counted separately.
    const other = await accessFromPermissions(provider(FULL), { ...ACTOR, id: 'u2' }, 'contact')
    const otherJob = await service.upload('contacts', file, { access: other })
    await expect(service.dryRun(otherJob.id, { access: other })).resolves.toBeDefined()
    // The operator's CLI is not capped.
    const systemJob = await service.upload('contacts', file, { access: systemAccess('cli') })
    for (let i = 0; i < 4; i++) await service.dryRun(systemJob.id, { access: systemAccess('cli') })
    // An hour later the actor may dry-run again.
    advance(60 * 60 * 1000)
    await expect(service.dryRun(job.id, { access })).resolves.toBeDefined()
    // A caller that may not import is refused before it uses any allowance.
    const noImport = actorAccess(ACTOR, { import: false, update: false, export: true })
    expect(await refusal(() => service.dryRun(job.id, { access: noImport }))).toMatchObject({
      code: 'import_export_forbidden',
    })
  })

  it('the cap is validated in the config', () => {
    expect(() => defineImportExport({ maxDryRunsPerHour: 0, models: {} })).toThrow()
    expect(defineImportExport({ models: {} }).maxDryRunsPerHour).toBe(30)
  })

  it('every export is audited: completed with columns, filter names and rows; refused too', async () => {
    const { service, events } = setup()
    const access = await actorFull()
    await service.export({
      model: 'contacts',
      format: 'csv',
      access,
      columns: ['name'],
      where: { tier: 'pro' },
    })
    expect(events).toEqual([
      expect.objectContaining({
        action: 'import_export.export',
        outcome: 'completed',
        actor: { id: 'u1', type: 'user' },
        resource: { type: 'contact' },
        model: 'contacts',
        format: 'csv',
        columns: ['name'],
        filters: ['tier'],
        rows: 1,
      }),
    ])
    expect(JSON.stringify(events)).not.toContain('pro')
    events.length = 0
    await expect(
      service.export({ model: 'contacts', format: 'csv', access, columns: ['age'] }),
    ).rejects.toSatisfy((e) => isImportExportError(e, 'unknown_column'))
    const { 'contact.export': _, ...withoutExport } = FULL
    const viewer = await accessFromPermissions(provider(withoutExport), ACTOR, 'contact')
    await expect(
      service.export({ model: 'contacts', format: 'csv', access: viewer }),
    ).rejects.toSatisfy((e) => isImportExportError(e, 'import_export_forbidden'))
    expect(events.map((e) => [e.outcome, e.reason, e.columns])).toEqual([
      ['refused', 'unknown_column', ['age']],
      ['refused', 'import_export_forbidden', []],
    ])
  })

  it('the engine audits failed and refused exports itself; a throwing hook changes nothing', async () => {
    const events: ExportAuditEvent[] = []
    await expect(
      all(
        exportRows({
          model: contacts(),
          access: systemAccess('cli'),
          format: 'csv',
          maxRows: 1,
          onAudit: (e) => events.push(e),
        }),
      ),
    ).rejects.toSatisfy((e) => isImportExportError(e, 'too_many_rows'))
    expect(events.map((e) => [e.outcome, e.reason, e.actor])).toEqual([
      ['failed', 'too_many_rows', { id: 'cli', type: 'system' }],
    ])
    const thrower = () => {
      throw new Error('sink down')
    }
    const rows = await all(
      exportRows({ model: contacts(), access: systemAccess(), format: 'csv', onAudit: thrower }),
    )
    expect(rows.length).toBeGreaterThan(0)
    emitAudit(undefined, events[0] as ExportAuditEvent)
  })

  it('auditToLogger writes info for completed and warn for refused, marked audit', () => {
    const lines: Array<{ level: string; msg: string; fields: LogFields }> = []
    const logger = memoryLogger(lines)
    const hook = auditToLogger(logger)
    const base = {
      access: systemAccess(),
      model: 'contacts',
      resourceType: 'contact',
      format: 'csv',
      columns: ['name'],
      filters: [],
      rows: 2,
      tenantId: 't1',
      now: () => new Date('2026-11-27T00:00:00.000Z'),
    }
    hook(exportAuditEvent({ ...base, outcome: 'completed' }))
    hook(exportAuditEvent({ ...base, outcome: 'refused', code: 'import_export_forbidden' }))
    expect(
      lines.map((l) => [l.level, l.fields['audit'], l.fields['outcome'], l.fields['tenantId']]),
    ).toEqual([
      ['info', true, 'completed', 't1'],
      ['warn', true, 'refused', 't1'],
    ])
    expect(exportAuditEvent({ ...base, outcome: 'completed' }).actor).toBeNull()
  })

  it('the service audits to its logger when no hook is given', async () => {
    const lines: Array<{ level: string; msg: string; fields: LogFields }> = []
    const disk = createMemoryDisk({ name: 'local' })
    const service = createImportExport({
      config: defineImportExport({ models: { contacts: importable(Contact) } }),
      storage: createStorageManager({ default: 'local', disks: [disk] }),
      logger: memoryLogger(lines),
    })
    await service.export({
      model: 'contacts',
      format: 'csv',
      access: systemAccess('cli'),
      columns: ['name'],
    })
    expect(lines.filter((l) => l.fields['audit'] === true).map((l) => l.fields['outcome'])).toEqual(
      ['completed'],
    )
  })
})

/** A logger that keeps what it is given. */
function memoryLogger(
  lines: Array<{ level: string; msg: string; fields: LogFields }>,
  bindings: LogFields = {},
): Logger {
  const write =
    (level: string) =>
    (msg: string, fields: LogFields = {}) =>
      lines.push({ level, msg, fields: { ...bindings, ...fields } })
  return {
    trace: write('trace'),
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    fatal: write('fatal'),
    child: (more) => memoryLogger(lines, { ...bindings, ...more }),
    isLevelEnabled: () => true,
    flush: async () => undefined,
  }
}
