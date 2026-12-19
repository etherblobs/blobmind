// Blobmind browser chat: take a .gguf the person rebuilt from Ethereum, check its sha-256 against the
// fingerprint stored on-chain, then run it in this tab with wllama (llama.cpp compiled to WebAssembly).
// Nothing is uploaded: the file is read from disk by the browser and never leaves the device.
import { Wllama } from './vendor/wllama/index.js'

const $ = (id) => document.getElementById(id)
const MAX_BYTES = 3 * 1024 ** 3 // a browser tab cannot hold much more than this while loading

// ---------- incremental SHA-256 (WebCrypto cannot hash a file in pieces) ----------
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
class Sha256 {
  constructor() {
    this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
    this.buf = new Uint8Array(64)
    this.bl = 0
    this.len = 0
    this.w = new Uint32Array(64)
  }
  block(b, o) {
    const w = this.w
    const h = this.h
    for (let t = 0; t < 16; t++) w[t] = ((b[o + 4 * t] << 24) | (b[o + 4 * t + 1] << 16) | (b[o + 4 * t + 2] << 8) | b[o + 4 * t + 3]) >>> 0
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15]
      const c = w[t - 2]
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((c >>> 17) | (c << 15)) ^ ((c >>> 19) | (c << 13)) ^ (c >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0
    }
    let a = h[0], b2 = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7]
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const mj = (a & b2) ^ (a & c) ^ (b2 & c)
      const t2 = (S0 + mj) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b2; b2 = a; a = (t1 + t2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b2) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0
  }
  update(data) {
    this.len += data.length
    let i = 0
    if (this.bl) {
      const n = Math.min(64 - this.bl, data.length)
      this.buf.set(data.subarray(0, n), this.bl)
      this.bl += n
      i = n
      if (this.bl === 64) { this.block(this.buf, 0); this.bl = 0 }
    }
    for (; i + 64 <= data.length; i += 64) this.block(data, i)
    if (i < data.length) { this.buf.set(data.subarray(i), 0); this.bl = data.length - i }
  }
  hex() {
    const bitsHi = Math.floor(this.len / 0x20000000)
    const bitsLo = (this.len << 3) >>> 0
    const padLen = this.bl < 56 ? 56 - this.bl : 120 - this.bl
    const pad = new Uint8Array(padLen + 8)
    pad[0] = 0x80
    const dv = new DataView(pad.buffer)
    dv.setUint32(padLen, bitsHi)
    dv.setUint32(padLen + 4, bitsLo)
    const keep = this.len
    this.update(pad)
    this.len = keep
    return '0x' + [...this.h].map((x) => x.toString(16).padStart(8, '0')).join('')
  }
}

async function sha256File(file, onProgress) {
  const hash = new Sha256()
  const CHUNK = 8 * 1024 * 1024
  for (let off = 0; off < file.size; off += CHUNK) {
    hash.update(new Uint8Array(await file.slice(off, Math.min(off + CHUNK, file.size)).arrayBuffer()))
    onProgress(Math.min(off + CHUNK, file.size) / file.size)
    await new Promise((r) => setTimeout(r)) // let the page repaint
  }
  return hash.hex()
}

// ---------- the model list (hash source) ----------
let snap = { models: [], registry: '0xd34a521163e68e3d55347046c21588775c7d47ea' }
fetch('models.json', { cache: 'no-cache' }).then((r) => r.json()).then((j) => { snap = j }).catch(() => {})
const short = (h) => (h ? h.slice(0, 6) + '…' + h.slice(-4) : '')

// ---------- step 1: choose the file ----------
let theFile = null
let match = null
let loaded = false
let cur = 1

// ---------- wizard: one step per screen ----------
const panels = { 1: 'c1', 2: 'c2', 3: 'c3', 4: 'chat' }
function go(n) {
  cur = n
  for (const k in panels) $(panels[k]).hidden = Number(k) !== n
  document.querySelectorAll('#wzc li').forEach((li) => {
    const i = Number(li.dataset.s)
    li.className = i === n ? 'on' : i < n ? 'ok' : ''
  })
  document.querySelectorAll('#notes .nt').forEach((u) => (u.hidden = Number(u.dataset.s) !== n))
  if (n === 3) $('start').textContent = loaded ? 'Open the chat' : 'Start the model'
  fit()
  if (n === 4 && window.innerWidth > 640) $('in').focus({ preventScroll: true })
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(Number(b.dataset.go))))
document.querySelectorAll('#wzc li').forEach((li) => li.addEventListener('click', () => { if (Number(li.dataset.s) < cur) go(Number(li.dataset.s)) }))
function fit() {
  const wz = $('wz')
  if (!wz || wz.offsetParent === null) return
  const top = wz.getBoundingClientRect().top + window.scrollY
  const avail = window.innerHeight - top - 16
  const small = window.innerWidth <= 900 || avail < 520
  const chatFix = small && cur === 4
  // Desktop: one fixed screen. Phones and short windows: the page scrolls, except the chat, which fills the screen and scrolls only its messages.
  wz.classList.toggle('flow', small && !chatFix)
  wz.classList.toggle('chatfix', chatFix)
  if (chatFix) {
    const nav = document.querySelector('.nv')
    const navH = nav ? nav.offsetHeight : 0
    wz.style.height = Math.max(360, window.innerHeight - navH - 12) + 'px'
    window.scrollTo(0, Math.max(0, wz.getBoundingClientRect().top + window.scrollY - navH - 6))
  } else wz.style.height = small ? '' : avail + 'px'
}
function toEnd(el) {
  if ($('wz').classList.contains('flow')) el.scrollIntoView({ block: 'nearest' })
  else $('log').scrollTop = $('log').scrollHeight
}
window.addEventListener('resize', fit)
window.addEventListener('wz-fit', () => { fit(); window.scrollTo(0, 0); fit() })
window.wzGo = go
go(1)
fit()
async function resetEngine() {
  if (!loaded) return
  try { await wllama.exit() } catch (e) {}
  loaded = false
  history = []
  $('log').textContent = ''
  $('eng').textContent = ''
}
const copyBtns = () =>
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.cp')
    if (!b) return
    const t = $(b.dataset.c).textContent
    if (navigator.clipboard) navigator.clipboard.writeText(t)
    const old = b.textContent
    b.textContent = 'Copied'
    setTimeout(() => (b.textContent = old), 1200)
  })
copyBtns()

// ---------- remember the last verified file (so a refresh does not start over) ----------
const idb = () => new Promise((res, rej) => { const r = indexedDB.open('blobmind', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
async function kvGet(k) { try { const db = await idb(); return await new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error) }) } catch (e) { return undefined } }
async function kvSet(k, v) { try { const db = await idb(); await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error) }) } catch (e) {} }
async function kvDel(k) { try { const db = await idb(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = res }) } catch (e) {} }
let lastHandle = null

const drop = $('drop')
const PICK = { types: [{ description: 'GGUF model', accept: { 'application/octet-stream': ['.gguf'] } }], excludeAcceptAllOption: false }
async function pick() {
  if (!('showOpenFilePicker' in window)) return $('file').click()
  try {
    const [h] = await window.showOpenFilePicker(PICK)
    choose(await h.getFile(), h)
  } catch (e) { /* the person closed the dialog */ }
}
drop.addEventListener('click', (e) => { if ('showOpenFilePicker' in window) { e.preventDefault(); pick() } })
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick() } })
;['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over') }))
;['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over') }))
drop.addEventListener('drop', async (e) => {
  const f = e.dataTransfer && e.dataTransfer.files[0]
  if (!f) return
  const item = e.dataTransfer.items && e.dataTransfer.items[0]
  const hp = item && item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(() => null) : null
  const h = hp ? await hp : null
  choose(f, h && h.kind === 'file' ? h : null)
})
$('file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) choose(f) })

async function restoreLast() {
  const last = await kvGet('last')
  if (!last) return
  $('againt').textContent = 'Last time: ' + last.name + ' (' + (last.size / 1048576).toFixed(0) + ' MB), verified for ' + last.model + '.'
  lastHandle = last.handle || null
  $('againb').hidden = !lastHandle
  if (!lastHandle) $('againt').textContent += ' Choose it again below.'
  $('again').hidden = false
  go(2)
}
$('againb').addEventListener('click', async () => {
  try {
    let perm = await lastHandle.queryPermission({ mode: 'read' })
    if (perm !== 'granted') perm = await lastHandle.requestPermission({ mode: 'read' })
    if (perm !== 'granted') return
    choose(await lastHandle.getFile(), lastHandle, true)
  } catch (e) {
    $('againt').textContent = 'That file is no longer where it was. Choose it again below.'
    $('againb').hidden = true
  }
})
$('forget').addEventListener('click', async (e) => { e.preventDefault(); await kvDel('last'); lastHandle = null; $('again').hidden = true })

const fmtGB = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + ' GB' : (n / 1024 ** 2).toFixed(0) + ' MB')

async function choose(file, handle, auto) {
  theFile = null
  match = null
  $('n2').disabled = true
  $('c2').classList.add('picked')
  await resetEngine()
  $('b2').style.width = '0%'
  $('fname').textContent = file.name + ' · ' + fmtGB(file.size)
  const res = $('vres')
  res.className = 'sm'
  res.textContent = ''
  if (!/\.gguf$/i.test(file.name)) return fail('This is not a .gguf file. Choose the file that the command wrote.')
  if (file.size > MAX_BYTES) return fail('This file is ' + fmtGB(file.size) + '. A browser tab cannot hold more than about 3 GB, so this model is for the command line, not for this page.')
  // cheap check first: a .gguf starts with the bytes "GGUF"
  const magic = new TextDecoder().decode(new Uint8Array(await file.slice(0, 4).arrayBuffer()))
  if (magic !== 'GGUF') return fail('This file does not look like a model file (it does not start with GGUF). Is the download finished?')
  res.textContent = 'Computing the fingerprint on your device…'
  const t0 = performance.now()
  let got
  try {
    got = await sha256File(file, (p) => { $('b2').style.width = (p * 100).toFixed(1) + '%' })
  } catch (e) {
    return fail('Could not read the file: ' + (e && e.message ? e.message : e))
  }
  const secs = ((performance.now() - t0) / 1000).toFixed(1)
  const hit = (snap.models || []).find((m) => m.fileSha256 && m.fileSha256.toLowerCase() === got.toLowerCase() && Number(m.totalBytes) === file.size)
  if (!hit) {
    const feat = (snap.models || []).find((m) => m.id === 2)
    res.className = 'warn'
    res.innerHTML = '<b>This file does not match any model in the registry list.</b> Fingerprint of your file: <span class="mono"></span>' +
      (feat ? '<br>Expected for ' + feat.name + ': <span class="mono"></span>' : '') +
      '<br>The file may be incomplete or changed, so it was not started. Run the command again. If you uploaded a new model just now, the list can take up to an hour to show it.'
    const ms = res.querySelectorAll('.mono')
    ms[0].textContent = got
    if (feat && ms[1]) ms[1].textContent = feat.fileSha256
    return
  }
  theFile = file
  match = hit
  res.className = 'okk'
  res.textContent = '✓ sha256 matches the fingerprint stored on Ethereum for ' + hit.name + ' (checked in ' + secs + ' s)'
  $('gpurow').hidden = !('gpu' in navigator)
  $('start').disabled = false
  $('n2').disabled = false
  fillProof(got, hit)
  $('again').hidden = true
  kvSet('last', { handle: handle || undefined, name: file.name, size: file.size, sha: got, model: hit.name, at: Date.now() })
  if (auto) go(3)
}

function fail(msg) {
  const res = $('vres')
  res.className = 'warn'
  res.textContent = msg
}

function fillProof(got, m) {
  $('bname').textContent = '✓ ' + m.name
  $('bh').textContent = short(got)
  $('h1').textContent = got
  $('h2').textContent = m.fileSha256
  const reg = snap.registry || '0xd34a521163e68e3d55347046c21588775c7d47ea'
  $('reg').textContent = short(reg)
  $('regl').href = 'https://dora.hegota-devnet-0.ethpandaops.io/search?q=' + reg
  $('ment').textContent = '#' + m.id + ' · owner ' + short(m.owner) + ' · ' + m.blobCount + ' blobs'
  $('mroot').textContent = short(m.manifestRoot)
}

// ---------- step 3: start the engine ----------
const wllama = new Wllama({ default: './vendor/wllama/wasm/wllama.wasm' })
let history = []
let busy = false
let onGpu = false

$('start').addEventListener('click', async () => {
  if (!theFile) return
  if (loaded) return go(4)
  $('start').disabled = true
  const eng = $('eng')
  eng.className = 'sm'
  eng.textContent = 'Starting the engine. Loading ' + fmtGB(theFile.size) + ' into memory can take up to a minute…'
  try {
    const useGpu = !$('gpu').hidden && $('gpu').checked
    await wllama.loadModel([theFile], { n_ctx: 2048, n_gpu_layers: useGpu ? 999 : 0 })
    onGpu = useGpu
  } catch (e) {
    eng.className = 'warn'
    eng.textContent = 'The engine could not load this file: ' + (e && e.message ? e.message : e) + '. If this is a memory problem, close other tabs and try again, or use the command line.'
    $('start').disabled = false
    return
  }
  loaded = true
  eng.textContent = 'Ready.'
  $('start').disabled = false
  go(4)
})

function overlay(which) {
  const o = $(which).hidden
  $('proof').hidden = true
  $('know').hidden = true
  $('pt').textContent = 'See the proof'
  $('kt').textContent = 'Good to know'
  if (o) {
    $(which).hidden = false
    if (which === 'proof') $('pt').textContent = 'Hide the proof'
    else $('kt').textContent = 'Hide'
  }
}
$('pt').addEventListener('click', () => overlay('proof'))
$('kt').addEventListener('click', () => overlay('know'))

// ---------- chat ----------
const THINK = /<think>[\s\S]*?<\/think>\s*/g
function show(el, raw) {
  const txt = raw.replace(THINK, '')
  const open = txt.indexOf('<think>')
  if (open >= 0) {
    el.textContent = txt.slice(0, open)
    const i = document.createElement('i')
    i.textContent = 'thinking…'
    el.appendChild(i)
  } else el.textContent = txt
}
let ctl = null
let restarts = 0
function cliHint(el) {
  const d = document.createElement('div')
  d.className = 'sm'
  d.style.marginTop = '8px'
  d.append('Getting stuck again and again? The browser is the slow, fragile way to run it. Chat in your terminal instead: ')
  const a = document.createElement('a')
  a.href = '#'
  a.className = 'ext'
  a.textContent = 'open the “On your computer” steps'
  a.addEventListener('click', (e) => { e.preventDefault(); $('tb-cli').click(); window.scrollTo(0, 0) })
  d.append(a, '.')
  el.appendChild(d)
}
$('stop').addEventListener('click', () => ctl && ctl.abort())
$('f').addEventListener('submit', async (e) => {
  e.preventDefault()
  const t = $('in').value.trim()
  if (!t || busy) return
  busy = true
  $('in').value = ''
  $('send').hidden = true
  $('stop').hidden = false
  const add = (c, x) => { const d = document.createElement('div'); d.className = 'msg ' + c; d.textContent = x; $('log').appendChild(d); toEnd(d); return d }
  add('me', t)
  history.push({ role: 'user', content: t })
  if (history.length > 5) history = history.slice(-5)
  const a = add('ai', '')
  let raw = ''
  let n = 0
  const t0 = performance.now()
  ctl = new AbortController()
  try {
    const stream = await wllama.createChatCompletion({ messages: history, stream: true, max_tokens: 320, temperature: 0.7, cache_prompt: false, abortSignal: ctl.signal })
    for await (const ch of stream) {
      const d = ch.choices && ch.choices[0] && ch.choices[0].delta && ch.choices[0].delta.content
      if (d) {
        raw += d
        n++
        show(a, raw)
        toEnd(a)
        $('stat').textContent = (n / ((performance.now() - t0) / 1000)).toFixed(1) + ' tokens per second on this device'
      }
    }
  } catch (err) {
    if (!(err && /abort/i.test(String(err.name || err.message)))) {
      a.textContent = raw.replace(THINK, '') + '\n[error: ' + (err && err.message ? err.message : err) + ']'
    }
  }
  if (!raw && !(ctl && ctl.signal.aborted)) {
    // The engine produced nothing. Restart it (on the processor) and ask once more with just this question.
    a.textContent = 'The engine got stuck, so it is restarting. One moment…'
    restarts++
    try {
      await wllama.exit()
      $('gpu').checked = false
      onGpu = false
      await wllama.loadModel([theFile], { n_ctx: 2048, n_gpu_layers: 0 })
      history = [{ role: 'user', content: t }]
      raw = ''
      n = 0
      const t1 = performance.now()
      ctl = new AbortController()
      const stream2 = await wllama.createChatCompletion({ messages: history, stream: true, max_tokens: 320, temperature: 0.7, cache_prompt: false, abortSignal: ctl.signal })
      for await (const ch of stream2) {
        const d = ch.choices && ch.choices[0] && ch.choices[0].delta && ch.choices[0].delta.content
        if (d) { raw += d; n++; show(a, raw); toEnd(a); $('stat').textContent = (n / ((performance.now() - t1) / 1000)).toFixed(1) + ' tokens per second on this device' }
      }
    } catch (err) {
      a.textContent = 'Could not restart the engine (' + (err && err.message ? err.message : err) + '). Reload the page and start again.'
    }
    if (!raw && !a.textContent.startsWith('Could not')) a.textContent = 'The model returned no text. Reload the page and try again.'
    if (!raw || restarts >= 2) cliHint(a)
  }
  const final = raw.replace(THINK, '').trim()
  if (!final && !a.textContent) a.textContent = '(no answer)'
  history.push({ role: 'assistant', content: final.slice(0, 700) })
  busy = false
  ctl = null
  $('send').hidden = false
  $('stop').hidden = true
  if (window.innerWidth > 640) $('in').focus({ preventScroll: true })
})

restoreLast()
