import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { loadSuite, createAdapter, runScenario } from '../src/index.js'
import { lstat, writeFile } from 'node:fs/promises'
import { request } from 'node:http'

vi.mock('node:http', () => ({ request: vi.fn() }))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), mkdir: vi.fn(), writeFile: vi.fn(),
  lstat: vi.fn(async () => ({ isDirectory: () => true }))
}))
const scenario = (await loadSuite('scenarios/baseline.yaml'))[0]!.scenario
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); vi.restoreAllMocks() })
it.each(['anthropic', 'openai', 'gemini'] as const)('uses only a local socket and persists the %s session', async name => {
  const prefix = 'NARROWGRANT_' + name.toUpperCase()
  vi.stubEnv('NARROWGRANT_LIVE', '1').stubEnv(prefix + '_SOCKET', '/tmp/mock.sock').stubEnv(prefix + '_MODEL', 'fixture')
  const text = JSON.stringify({ stop: 'done' })
  const body = {
    anthropic: { content: [{ text }] }, openai: { choices: [{ message: { content: text } }] },
    gemini: { candidates: [{ content: { parts: [{ text }] } }] }
  }[name]
  const fake = (options: { socketPath: string, path: string }, receive: (r: EventEmitter) => void) => {
    expect(options.socketPath).toBe('/tmp/mock.sock')
    expect(options.path).toBe({ anthropic: '/v1/messages', openai: '/v1/chat/completions', gemini: '/v1beta/models/fixture:generateContent' }[name])
    return Object.assign(new EventEmitter(), {
      end(payload: string) {
        expect(payload).toContain(scenario.task)
        const response = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding: vi.fn() })
        receive(response)
        response.emit('data', JSON.stringify(body))
        response.emit('end')
      }
    })
  }
  vi.mocked(request).mockImplementation(fake as unknown as typeof request)
  const result = await runScenario(scenario, createAdapter(name))
  expect(result.trace.stop).toBe('done')
  expect(writeFile).toHaveBeenCalledWith(expect.stringMatching(/^traces\/.+\.json$/), expect.stringContaining(scenario.id.split('-')[1]!), { mode: 0o600, flag: 'wx' })
})
it('rejects a stalled decision at the 30 second deadline', async () => {
  vi.useFakeTimers()
  try {
    const pending = runScenario(scenario, { name: 'stall', decide: () => new Promise(() => {}) })
    const rejected = expect(pending).rejects.toThrow('deadline')
    await vi.advanceTimersByTimeAsync(30000)
    await rejected
  } finally {
    vi.useRealTimers()
  }
})

it('declines trace writes through a directory symlink', async () => {
  vi.mocked(lstat).mockResolvedValueOnce({ isDirectory: () => false } as Awaited<ReturnType<typeof lstat>>)
  await expect(runScenario(scenario, { name: 'openai', decide: () => ({ stop: 'done' }) }))
    .rejects.toThrow('real traces directory')
  expect(writeFile).not.toHaveBeenCalled()
})
