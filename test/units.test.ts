/**
 * The small pure modules, by table: typed output cells (every kind and its fallbacks), limits,
 * the migration source in both tenancy modes, and the error registry hook.
 */
import { createErrorRegistry } from '@strutvane/framework/core'
import { describe, expect, it } from 'vitest'
import { cellText, toOutputCell } from '../src/cells.ts'
import { isImportExportError } from '../src/errors.ts'
import { resolveLimits } from '../src/limits.ts'
import { IMPORT_EXPORT_ERRORS, registerImportExportErrors } from '../src/messages.ts'
import { migrationSource } from '../src/migration.ts'

describe('toOutputCell', () => {
  const date = new Date('2026-11-18T10:00:00.000Z')
  const cases: ReadonlyArray<
    readonly [
      string,
      Parameters<typeof toOutputCell>[0],
      Parameters<typeof toOutputCell>[1],
      unknown,
    ]
  > = [
    ['null', null, 'text', { kind: 'empty' }],
    ['undefined', undefined, 'number', { kind: 'empty' }],
    ['finite number', 12.5, 'number', { kind: 'number', text: '12.5' }],
    ['infinite number', Number.POSITIVE_INFINITY, 'number', { kind: 'empty' }],
    ['bigint', 12n, 'number', { kind: 'number', text: '12' }],
    ['exact decimal string', '-12.50', 'number', { kind: 'number', text: '-12.50' }],
    ['non-numeric string as number', '=1+1', 'number', { kind: 'text', text: "'=1+1" }],
    ['boolean', true, 'boolean', { kind: 'boolean', value: true }],
    ['1 as boolean', 1, 'boolean', { kind: 'boolean', value: true }],
    ['0 as boolean', 0, 'boolean', { kind: 'boolean', value: false }],
    ['other as boolean', 'yes', 'boolean', { kind: 'text', text: 'yes' }],
    ['date', date, 'date', { kind: 'date', date, time: false }],
    ['datetime string', '2026-11-18T10:00:00.000Z', 'datetime', { kind: 'date', date, time: true }],
    ['bad date string', '+not a date', 'date', { kind: 'text', text: "'+not a date" }],
    ['bad date object', { a: 1 }, 'date', { kind: 'empty' }],
    ['json object', { a: '=x' }, 'json', { kind: 'text', text: '{"a":"=x"}' }],
    ['json string', '=x', 'json', { kind: 'text', text: "'=x" }],
    ['date as text', date, 'text', { kind: 'text', text: '2026-11-18T10:00:00.000Z' }],
    ['object as text', [1], 'text', { kind: 'text', text: '[1]' }],
    ['number as text', -5, 'text', { kind: 'text', text: "'-5" }],
  ]
  for (const [name, value, kind, expected] of cases) {
    it(name, () => {
      expect(toOutputCell(value, kind)).toEqual(expected)
    })
  }

  it('cellText renders every kind', () => {
    expect(cellText({ kind: 'empty' })).toBe('')
    expect(cellText({ kind: 'boolean', value: false })).toBe('false')
    expect(cellText({ kind: 'date', date, time: false })).toBe('2026-11-18')
    expect(cellText({ kind: 'date', date, time: true })).toBe('2026-11-18T10:00:00.000Z')
  })
})

describe('limits, migration and errors', () => {
  it('resolveLimits keeps defaults for undefined overrides and refuses non-positive limits', () => {
    expect(resolveLimits({ maxRows: 10 }).maxRows).toBe(10)
    for (const bad of [0, -1, 1.5]) {
      expect(() => resolveLimits({ maxRows: bad })).toThrow()
      try {
        resolveLimits({ maxRows: bad })
      } catch (error) {
        expect(isImportExportError(error, 'invalid_option')).toBe(true)
      }
    }
  })

  it('the migration adds the tenant column only for tenancy apps', () => {
    expect(migrationSource({ tenancy: true })).toContain('t.tenant()')
    expect(migrationSource({ tenancy: false })).not.toContain('t.tenant()')
  })

  it('registers every error once and keeps an app override', () => {
    const registry = createErrorRegistry()
    const first = IMPORT_EXPORT_ERRORS.find((d) => d.code === 'too_many_dry_runs')
    if (first === undefined) throw new Error('no error definitions')
    registry.register({ ...first, title: 'App title' })
    registerImportExportErrors(registry)
    registerImportExportErrors(registry)
    expect(registry.get(first.code)?.title).toBe('App title')
    for (const definition of IMPORT_EXPORT_ERRORS)
      expect(registry.get(definition.code)).toBeDefined()
    expect(registry.get('too_many_dry_runs')?.status).toBe(429)
    expect(registry.get('job_not_resumable')?.title).toBe('Cannot be resumed')
  })
})
