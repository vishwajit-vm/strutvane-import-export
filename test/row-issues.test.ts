/**
 * How a failed row write becomes row issues. Framework 0.2.0-next.6 turns engine constraint errors
 * into typed ORM errors (`UniqueViolationError`, `ReferenceViolationError`, `ValueViolationError`)
 * that name the columns: each kind maps to its issue code, only a column of the import is ever
 * reported (a tenant or unrelated column the engine named is not), and the engine's wording never is.
 */
import type { Connection } from '@strutvane/framework/database'
import {
  ReferenceViolationError,
  UniqueViolationError,
  ValueViolationError,
} from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { rowIssues } from '../src/import/run.ts'

/** Only the grammar check is read; the typed errors must be recognised before it. */
const connection = { grammar: { isUniqueViolation: () => false } } as unknown as Connection
const COLUMNS = ['name', 'email', 'company_id', 'balance'] as const
const cause = { cause: new Error('engine detail with the rejected value') }

describe('rowIssues with typed ORM constraint errors', () => {
  const cases = [
    ['unique', new UniqueViolationError('contacts', ['email'], cause), ['email']],
    [
      'invalid_reference',
      new ReferenceViolationError('contacts', 'missing', ['company_id'], cause),
      ['company_id'],
    ],
    ['invalid', new ValueViolationError('contacts', ['balance'], cause), ['balance']],
  ] as const

  for (const [code, error, path] of cases) {
    it(`${error.name} → ${code} on the named column`, () => {
      expect(rowIssues(error, connection, COLUMNS)).toEqual([{ path, code }])
    })
  }

  it('never reports a column that is not part of the import', () => {
    const error = new UniqueViolationError('contacts', ['tenant_id', 'api_token'], cause)
    expect(rowIssues(error, connection, COLUMNS)).toEqual([{ path: [], code: 'unique' }])
  })

  it('falls back to the column the engine message names when the error names none', () => {
    const error = new UniqueViolationError('contacts', [], {
      cause: new Error('UNIQUE constraint failed: contacts.email'),
    })
    expect(rowIssues(error, connection, COLUMNS)).toEqual([{ path: ['email'], code: 'unique' }])
  })

  it('keeps the engine wording out of the issue', () => {
    const issues = rowIssues(new ValueViolationError('contacts', [], cause), connection, COLUMNS)
    expect(JSON.stringify(issues)).not.toContain('rejected value')
  })
})
