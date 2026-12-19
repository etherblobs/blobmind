// Writes site/models.json: a saved copy of every model in the registry, used by the Models page when
// the browser cannot read the chain directly. Curation (which models are featured or hidden) is kept.
//   npm run list-models
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { publicClient, registryAddress } from '../src/lib/env.js'
import { readModel, registryAbi } from '../src/lib/registry.js'

const file = new URL('../site/models.json', import.meta.url)
const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
const curation = old.curation ?? { featured: [], hidden: [] }

const c = publicClient()
const reg = registryAddress()
const next = Number(await c.readContract({ address: reg, abi: registryAbi(), functionName: 'nextModelId' }))
const models = []
for (let id = 1; id < next; id++) {
  const m = await readModel(c, reg, BigInt(id))
  if (m.status === 0) continue
  models.push({ id, name: m.name, status: m.status, blobCount: m.blobCount, blobsRegistered: m.blobsRegistered, totalBytes: m.totalBytes.toString(), fileSha256: m.fileSha256, manifestRoot: m.manifestRoot, owner: m.owner })
}
writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), registry: reg, curation, models }, null, 2) + '\n')
console.log(`saved ${models.length} models to site/models.json`)
