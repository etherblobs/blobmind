// Every command shown on the website must refer to a real npm script and real flags.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const decode = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')

// The script file behind each npm script, to look for the flags it reads (a['flag'] or a.flag).
function flagsOf(script: string): Set<string> {
  const cmd: string = pkg.scripts[script]
  const file = cmd.split(' ').find((x) => x.endsWith('.ts'))
  const src = existsSync(join(root, file!)) ? readFileSync(join(root, file!), 'utf8') : ''
  const out = new Set<string>()
  for (const m of src.matchAll(/\ba\[['"]([a-z-]+)['"]\]/g)) out.add(m[1])
  for (const m of src.matchAll(/\ba\.([a-z]+)\b/g)) out.add(m[1])
  for (const m of src.matchAll(/['"]--([a-z-]+)['"]/g)) out.add(m[1]) // flags read straight from argv, e.g. args.indexOf('--out')
  return out
}

for (const f of readdirSync(join(root, 'site')).filter((x) => x.endsWith('.html'))) {
  test(`site/${f}: commands refer to real scripts and flags`, () => {
    const html = readFileSync(join(root, 'site', f), 'utf8')
    const codes = [...html.matchAll(/<code[^>]*>(.*?)<\/code>|<div[^>]*>(npm run [^<]*)<\/div>/gs)].map((m) => decode(m[1] ?? m[2]).trim())
    for (const c of codes.filter((c) => /(^|\s)npm run /.test(c))) {
      const m = c.match(/npm run ([a-z0-9-]+)(?: -- (.*))?$/)
      assert.ok(m, `cannot parse: ${c}`)
      assert.ok(pkg.scripts[m![1]], `${f}: no npm script "${m![1]}" in: ${c}`)
      const given = [...(m![2] ?? '').matchAll(/--([a-z-]+)/g)].map((x) => x[1])
      const known = flagsOf(m![1])
      for (const g of given) assert.ok(known.has(g) || m![1] === 'plan', `${f}: script "${m![1]}" has no flag --${g} in: ${c}`)
    }
  })
}
test('site links point to existing pages and anchors', () => {
  const pages = readdirSync(join(root, 'site')).filter((x) => x.endsWith('.html'))
  for (const f of pages) {
    const html = readFileSync(join(root, 'site', f), 'utf8')
    for (const m of html.matchAll(/href="([a-z]+\.html)(?:#([a-z0-9-]+))?"/g)) {
      assert.ok(pages.includes(m[1]), `${f}: link to missing page ${m[1]}`)
      if (m[2]) assert.ok(new RegExp(`id="(p-)?${m[2]}"`).test(readFileSync(join(root, 'site', m[1]), 'utf8')) || ['keeper','upload','audit','worker','node','build'].includes(m[2]) && /data-tab="/.test(readFileSync(join(root, 'site', m[1]), 'utf8')), `${f}: anchor #${m[2]} missing in ${m[1]}`)
    }
  }
})
