// Talks to `codex app-server`: JSON-RPC 2.0 messages, one per line, on the
// program's standard input and output. The transport is replaceable, so the
// tests can use a stand-in (fake.ts) instead of the real program.

import { spawn } from 'node:child_process'

export interface CodexTransport {
  send(line: string): void
  onLine(callback: (line: string) => void): void
  onExit(callback: (info: { code: number | null; stderr: string }) => void): void
  kill(): void
}

export interface SpawnOptions {
  args: string[]
  env: Record<string, string | undefined>
  cwd: string
}

export type SpawnCodex = (options: SpawnOptions) => CodexTransport

/** Starts the real program. */
export function spawnCodexProcess(binary: string): SpawnCodex {
  return ({ args, env, cwd }) => {
    const child = spawn(binary, args, { cwd, env: env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let buffer = ''
    let stderr = ''
    const lineListeners: ((line: string) => void)[] = []
    const exitListeners: ((info: { code: number | null; stderr: string }) => void)[] = []
    let exited: { code: number | null; stderr: string } | null = null
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) for (const listener of lineListeners) listener(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      // Keep the end only; it holds the reason when the program fails.
      stderr = (stderr + chunk).slice(-8000)
    })
    const finish = (code: number | null) => {
      if (exited) return
      exited = { code, stderr }
      for (const listener of exitListeners) listener(exited)
    }
    child.on('exit', (code) => finish(code))
    child.on('error', (err) => {
      stderr += `\n${err.message}`
      finish(null)
    })
    child.stdin.on('error', () => undefined)
    return {
      send: (line) => {
        if (!exited && child.stdin.writable) child.stdin.write(`${line}\n`)
      },
      onLine: (callback) => lineListeners.push(callback),
      onExit: (callback) => {
        if (exited) callback(exited)
        else exitListeners.push(callback)
      },
      kill: () => {
        if (!exited) child.kill()
      }
    }
  }
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null
  ) {
    super(message)
  }
}

type RequestHandler = (method: string, params: unknown) => Promise<unknown>
type NotificationHandler = (method: string, params: unknown) => void

/** A JSON-RPC connection to one app-server. */
export class CodexClient {
  private nextId = 1
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>()
  private readonly notificationHandlers: NotificationHandler[] = []
  private requestHandler: RequestHandler | null = null
  private exited: { code: number | null; stderr: string } | null = null
  private readonly exitHandlers: ((info: { code: number | null; stderr: string }) => void)[] = []

  constructor(private readonly transport: CodexTransport) {
    transport.onLine((line) => this.receive(line))
    transport.onExit((info) => {
      this.exited = info
      const reason = new RpcError(exitMessage(info), null)
      for (const { reject } of this.pending.values()) reject(reason)
      this.pending.clear()
      for (const handler of this.exitHandlers) handler(info)
    })
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.exited) return Promise.reject(new RpcError(exitMessage(this.exited), null))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.transport.send(JSON.stringify({ id, method, params }))
    })
  }

  notify(method: string, params: unknown): void {
    this.transport.send(JSON.stringify({ method, params }))
  }

  onNotification(handler: NotificationHandler): void {
    this.notificationHandlers.push(handler)
  }

  /** Answers the questions the program asks, such as approvals. */
  onRequest(handler: RequestHandler): void {
    this.requestHandler = handler
  }

  onExit(handler: (info: { code: number | null; stderr: string }) => void): void {
    if (this.exited) handler(this.exited)
    else this.exitHandlers.push(handler)
  }

  /** Says hello; the program answers nothing else before. */
  async initialize(version: string): Promise<void> {
    await this.request('initialize', {
      clientInfo: { name: 'opergent', title: 'Opergent', version },
      capabilities: { experimentalApi: true }
    })
    this.notify('initialized', {})
  }

  close(): void {
    this.transport.kill()
  }

  private receive(line: string): void {
    let message: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string; code?: number } }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.method && message.id !== undefined) {
      void this.answer(message.id, message.method, message.params)
      return
    }
    if (message.method) {
      for (const handler of this.notificationHandlers) {
        try {
          handler(message.method, message.params)
        } catch (err) {
          console.warn(`Error while handling ${message.method}:`, err)
        }
      }
      return
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new RpcError(message.error.message ?? 'Codex reported an error.', message.error.code ?? null))
      else pending.resolve(message.result)
    }
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      if (!this.requestHandler) throw new Error(`Not supported: ${method}`)
      const result = await this.requestHandler(method, params)
      this.transport.send(JSON.stringify({ id, result }))
    } catch (err) {
      this.transport.send(JSON.stringify({ id, error: { code: -32000, message: err instanceof Error ? err.message : String(err) } }))
    }
  }
}

export function exitMessage(info: { code: number | null; stderr: string }): string {
  const tail = info.stderr
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' ')
  return `Codex stopped${info.code !== null ? ` (exit code ${info.code})` : ''}${tail ? `: ${tail}` : '.'}`
}
