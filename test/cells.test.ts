/**
 * The formula guard as a class: every text a spreadsheet may read as a formula (a trigger after
 * any leading whitespace, tab or carriage return first, full-width triggers) is prefixed, ordinary
 * text is untouched, and the import side undoes exactly the prefix the export side added.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { neutralizeFormula, toOutputCell, unescapeFormulaPrefix } from '../src/cells.ts'

const TRIGGERS = ['=', '+', '-', '@', '\u{FF1D}', '\u{FF0B}', '\u{FF0D}', '\u{FF20}']
const LEADING = [
  '',
  ' ',
  '   ',
  '\u{A0}',
  '\u{202F}',
  '\u{2007}',
  '\u{3000}',
  '\u{FEFF}',
  '\u{200B}',
  '\u{2060}',
  '\n',
  ' \u{A0} ',
]

describe('neutralizeFormula', () => {
  for (const lead of LEADING) {
    for (const trigger of TRIGGERS) {
      const value = `${lead}${trigger}HYPERLINK("http://example.test","x")`
      it(`${JSON.stringify(lead)} + ${JSON.stringify(trigger)} is prefixed and round-trips`, () => {
        const out = neutralizeFormula(value)
        expect(out).toBe(`'${value}`)
        expect(unescapeFormulaPrefix(out)).toBe(value)
        expect(toOutputCell(value, 'text')).toEqual({ kind: 'text', text: `'${value}` })
      })
    }
  }

  it('tab or carriage return first is prefixed', () => {
    expect(neutralizeFormula('\tcmd')).toBe("'\tcmd")
    expect(neutralizeFormula('\r=1')).toBe("'\r=1")
  })

  it('ordinary text is unchanged, and so is an apostrophe that guards nothing', () => {
    for (const plain of ['Ada', 'a=b', ' hello', '\u{A0}x', 'x-y', 'mail@example.test', '']) {
      expect(neutralizeFormula(plain)).toBe(plain)
      expect(unescapeFormulaPrefix(plain)).toBe(plain)
    }
    expect(unescapeFormulaPrefix("'t Hooft")).toBe("'t Hooft")
    expect(unescapeFormulaPrefix("' hello")).toBe("' hello")
    expect(unescapeFormulaPrefix("'")).toBe("'")
  })

  it('property: whitespace runs before a trigger are prefixed, and the prefix round-trips', () => {
    const space = fc.constantFrom(
      ' ',
      '\u{A0}',
      '\u{2000}',
      '\u{2009}',
      '\u{3000}',
      '\u{FEFF}',
      '\u{200B}',
    )
    fc.assert(
      fc.property(
        fc.array(space, { maxLength: 8 }),
        fc.constantFrom(...TRIGGERS),
        fc.string(),
        (run, t, rest) => {
          const value = `${run.join('')}${t}${rest}`
          const out = neutralizeFormula(value)
          expect(out.startsWith("'")).toBe(true)
          expect(unescapeFormulaPrefix(out)).toBe(value)
        },
      ),
    )
  })
})
