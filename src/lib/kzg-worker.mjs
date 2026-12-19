// Worker thread: computes the KZG commitment and the 128 cell proofs of one blob at a time.
import { parentPort } from 'node:worker_threads'
import { loadKZG } from 'kzg-wasm'

const kzg = await loadKZG()
parentPort.on('message', ({ id, blobHex }) => {
  try {
    const commitment = kzg.blobToKZGCommitment(blobHex)
    const { proofs } = kzg.computeCellsAndKZGProofs(blobHex)
    parentPort.postMessage({ id, commitment, proofs })
  } catch (e) {
    parentPort.postMessage({ id, error: String(e && e.message ? e.message : e) })
  }
})
parentPort.postMessage({ ready: true })
