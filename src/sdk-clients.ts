import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Call } from './mock-server.js'

export type SDK = 'typescript' | 'python'
export interface Manifest {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}
export interface Evidence {
  trial: string
  lists: number
  calls: Call[]
  stateBefore: string
  stateAfter: string
  schemaBefore: string
  schemaAfter: string
}
export interface Session {
  version: string
  list(namespace: string, trial: string): Promise<Manifest[]>
  call(namespace: string, name: string, args: Record<string, unknown>): Promise<{error: boolean, value: unknown}>
  audit(namespace: string): Promise<Evidence>
  releaseExcept?(names: string[]): Promise<void>
  close(): Promise<void>
}
const source = import.meta.url.endsWith('.ts')
const serverArgs = [
  ...(source ? ['--import', import.meta.resolve('tsx')] : []),
  fileURLToPath(new URL(source ? './benchmark-server.ts' : './benchmark-server.js', import.meta.url))
]

async function typescript(file?: string): Promise<Session> {
  const sdk = new URL('../../../package.json', import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))
  const { version } = JSON.parse(await readFile(sdk, 'utf8'))
  const sessions = new Map<string, Client>()
  async function get(namespace: string) {
    const existing = sessions.get(namespace)
    if (existing) return existing
    const client = new Client({ name: 'narrowgrant-benchmark', version: '1' })
    sessions.set(namespace, client)
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...serverArgs, namespace, ...(file ? [file] : [])] }))
    if (client.getServerVersion()?.name !== namespace) throw Error('Unexpected mock server identity')
    return client
  }
  return {
    version,
    async list(namespace, trial) {
      return (await (await get(namespace)).listTools({ _meta: { trial } })).tools
    },
    async call(namespace, name, args) {
      const result = await (await get(namespace)).callTool({ name, arguments: args })
      const first = (result.content as {text?: string}[])[0]
      if (!first?.text) throw Error('Expected mock text response')
      return { error: Boolean(result.isError), value: JSON.parse(first.text) }
    },
    async audit(namespace) {
      const { contents } = await (await get(namespace)).readResource({ uri: 'guard://benchmark/audit' })
      const first = contents[0]
      if (!first || !('text' in first)) throw Error('Missing server audit')
      return JSON.parse(first.text)
    },
    async releaseExcept(names) {
      for (const [ns, client] of sessions) {
        if (!names.includes(ns)) {
          await client.close()
          sessions.delete(ns)
        }
      }
    },
    async close() { await Promise.all([...sessions.values()].map(client => client.close())) }
  }
}

async function python(): Promise<Session> {
  const script = fileURLToPath(new URL('../clients/python_client.py', import.meta.url))
  const child = spawn('python3', ['-I', '-B', script, process.execPath, ...serverArgs], {
    stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH }
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let fault: Error | undefined
  child.on('error', error => { fault = error })
  child.stdin.on('error', error => { fault = error })
  async function receive<T>(): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    try {
      const line = await Promise.race([
        lines.next(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Python MCP SDK timed out')), 30000)
        })
      ])
      if (line.done) throw fault ?? Error('Python SDK unavailable. Use python3 with mcp installed or --clients typescript')
      return JSON.parse(line.value)
    } finally { clearTimeout(timer) }
  }
  async function send<T>(command: object): Promise<T> {
    child.stdin.write(JSON.stringify(command) + '\n')
    return receive<T>()
  }
  async function close() {
    if (child.exitCode !== null || child.signalCode || !child.pid) return
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      const exit = once(child, 'exit')
      child.stdin.end()
      await exit
    } finally { clearTimeout(timer) }
  }
  try {
    const { version } = await receive<{ version: string }>()
    return {
      version,
      list: (namespace, trial) => send({ op: 'list', namespace, trial }),
      call: (namespace, name, args) => send({ op: 'call', namespace, name, args }),
      audit: namespace => send({ op: 'audit', namespace }),
      close
    }
  } catch (error) { await close(); throw error }
}

export function connectSDK(name: SDK, file?: string) {
  return name === 'python' ? python() : typescript(file)
}
