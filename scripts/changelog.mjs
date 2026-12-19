// Builds site/changelog.json from the git history, so the Changelog page updates itself on every publish.
//   npm run changelog
// Each commit is sorted into up to three groups, by the files it touched:
//   contract  contracts/ and the contract tests
//   site      everything under site/ (except the generated data files)
//   tools     everything else: scripts, library code, tests, docs, workflows
// To control the wording of an entry, add a line to the commit message:  Changelog: Plain sentence for readers.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const OUT = process.env.CHANGELOG_OUT ?? 'site/changelog.json'
const REPO = process.env.GITHUB_REPOSITORY ?? 'etherblobs/blobmind'
const GENERATED = new Set(['site/models.json', 'site/changelog.json'])
const CONTRACT = [/^contracts\//, /^test\/contract/]

const raw = execFileSync('git', ['log', '--no-merges', '--format=%x1e%H%x1f%aI%x1f%s%x1f%b%x1f', '--name-only'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

const entries = []
for (const block of raw.split('\x1e').slice(1)) {
  const [hash, date, subject, body, tail] = block.split('\x1f')
  const files = tail.split('\n').map((f) => f.trim()).filter(Boolean)
  const real = files.filter((f) => !GENERATED.has(f))
  if (real.length === 0) continue // data refreshes only (hourly models snapshot): not a change worth listing
  const cats = []
  if (real.some((f) => CONTRACT.some((r) => r.test(f)))) cats.push('contract')
  if (real.some((f) => f.startsWith('site/'))) cats.push('site')
  if (real.some((f) => !f.startsWith('site/') && !CONTRACT.some((r) => r.test(f)))) cats.push('tools')
  entries.push({ h: hash.slice(0, 7), date, t: title(subject, body), c: cats })
}

function title(subject, body) {
  const note = body.match(/^Changelog:\s*(.+)$/im)
  let t = (note ? note[1] : subject).trim().replace(/^(site|fix|docs|readme)\s*:\s*/i, '').replace(/\.$/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), repo: REPO, entries }) + '\n')
const count = (k) => entries.filter((e) => e.c.includes(k)).length
console.log(`${OUT}: ${entries.length} changes (site ${count('site')}, contract ${count('contract')}, tools ${count('tools')})`)
