import { spawn, type ChildProcess } from 'node:child_process'

export interface InferenceRequest {
  prompt: string
  maxTokens: number
  temperature: number // 0 = greedy, i.e. the most reproducible
  seed: number
}

export interface InferenceBackend {
  start(modelPath: string): Promise<void>
  complete(req: InferenceRequest): Promise<string>
  stop(): Promise<void>
}

/** Talks to llama.cpp's `llama-server` (HTTP). Spawns it, or attaches to LLAMA_URL if given. */
export class LlamaServerBackend implements InferenceBackend {
  private child?: ChildProcess
  private url: string
  constructor(opts: { url?: string; bin?: string; port?: number; ctx?: number; extraArgs?: string[] } = {}) {
    this.opts = opts
    this.url = opts.url ?? `http://127.0.0.1:${opts.port ?? 8081}`
  }
  private opts: { url?: string; bin?: string; port?: number; ctx?: number; extraArgs?: string[] }

  async start(modelPath: string) {
    if (!this.opts.url) {
      const port = this.opts.port ?? 8081
      this.child = spawn(
        this.opts.bin ?? 'llama-server',
        ['-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '-c', String(this.opts.ctx ?? 4096), ...(this.opts.extraArgs ?? [])],
        { stdio: ['ignore', 'inherit', 'inherit'] },
      )
      this.child.on('exit', (c) => console.error(`llama-server exited (${c})`))
    }
    for (let i = 0; i < 300; i++) {
      try {
        const r = await fetch(`${this.url}/health`)
        if (r.status === 200) return
      } catch {}
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error('llama-server did not become healthy in 300 s')
  }

  async complete(req: InferenceRequest) {
    const r = await fetch(`${this.url}/completion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: req.prompt, n_predict: req.maxTokens, temperature: req.temperature, seed: req.seed, cache_prompt: false, stream: false }),
    })
    if (!r.ok) throw new Error(`llama-server HTTP ${r.status}: ${await r.text()}`)
    return ((await r.json()) as { content: string }).content
  }

  async stop() {
    this.child?.kill('SIGTERM')
  }
}

/** For tests and dry runs without a model runtime. */
export class EchoBackend implements InferenceBackend {
  async start() {}
  async complete(req: InferenceRequest) {
    return `echo(${req.seed},${req.temperature},${req.maxTokens}): ${req.prompt}`
  }
  async stop() {}
}

/** Cut to at most `max` bytes without splitting a UTF-8 sequence. */
export function truncateUtf8(s: string, max: number): Uint8Array {
  const b = new TextEncoder().encode(s)
  if (b.length <= max) return b
  let end = max
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--
  return b.subarray(0, end)
}
