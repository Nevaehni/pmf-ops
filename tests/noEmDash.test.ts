import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import en from '../src/shared/locales/en.json'

/**
 * No em dashes in anything the app shows.
 *
 * That is every value in en.json, and every string literal, template literal
 * and JSX text under src/: the renderer's text goes through t(), but the main
 * process, the CLI and the MCP bridge build messages of their own that the UI
 * and agents show. Comments are code, not text, and are not checked.
 */
const EM = '—'
const ROOT = join(__dirname, '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [p] : []
  })
}

const TEXT_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText
])

describe('em dashes', () => {
  it('appear in no en.json value', () => {
    const offenders = Object.entries(en as Record<string, string>)
      .filter(([, v]) => v.includes(EM))
      .map(([k]) => k)
    expect(offenders).toEqual([])
  })

  it('appear in no string, template or JSX text under src/', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(join(ROOT, 'src'))) {
      const text = readFileSync(file, 'utf8')
      if (!text.includes(EM) && !/\\u2014|\\u\{2014\}/i.test(text)) continue
      const sf = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      )
      const visit = (n: ts.Node): void => {
        // The raw text, so an escaped \u2014 counts as much as the character.
        const raw = TEXT_KINDS.has(n.kind) ? n.getText(sf) : ''
        if (raw.includes(EM) || /\\u2014|\\u\{2014\}/i.test(raw)) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          offenders.push(`${relative(ROOT, file)}:${line}`)
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    expect(offenders).toEqual([])
  })
})
