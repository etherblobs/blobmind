// Compile every .sol under contracts/ with solc-js into artifacts/<Name>.json ({abi, bytecode}).
import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import solc from 'solc'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.sol') ? [p] : []
  })
}

const files = walk(join(root, 'contracts'))
const sources: Record<string, { content: string }> = {}
for (const f of files) sources[f.slice(root.length + 1)] = { content: readFileSync(f, 'utf8') }

const input = {
  language: 'Solidity',
  sources,
  settings: {
    // BLOBHASH needs cancun or later; prague is what the devnet runs at minimum.
    evmVersion: 'prague',
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
}

const out = JSON.parse(solc.compile(JSON.stringify(input)))
let failed = false
for (const e of out.errors ?? []) {
  console.error(`${e.severity}: ${e.formattedMessage}`)
  if (e.severity === 'error') failed = true
}
if (failed) process.exit(1)

mkdirSync(join(root, 'artifacts'), { recursive: true })
for (const [file, contracts] of Object.entries<any>(out.contracts)) {
  for (const [name, c] of Object.entries<any>(contracts)) {
    writeFileSync(
      join(root, 'artifacts', `${name}.json`),
      JSON.stringify({ contractName: name, source: file, abi: c.abi, bytecode: '0x' + c.evm.bytecode.object }, null, 2),
    )
    console.log(`compiled ${name} (${(c.evm.bytecode.object.length / 2).toString()} bytes initcode)`)
  }
}
