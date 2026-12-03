import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as http from 'http'
import { spawn } from 'child_process'
import { SASViyaApiClient } from '@sasjs/adapter/node'

const root = path.resolve(__dirname, '../../../..')
const adapterEntry = process.env.SASJS_TEST_ADAPTER_ENTRY
const hasProvider =
  !!adapterEntry ||
  typeof (SASViyaApiClient.prototype as any).withAccessTokenProvider ===
    'function'

describe('folder create process failures', () => {
  let dir: string, server: http.Server, url: string
  let calls: { url: string; auth?: string; body: string }[]
  let mode: 'folder' | 'expiry'

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-create-exit-'))
    calls = []
    mode = 'folder'
    let tokenRequests = 0
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        calls.push({ url: req.url!, auth: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        if (req.url === '/SASLogon/oauth/token') {
          tokenRequests++
          if (mode === 'expiry' && tokenRequests > 1) {
            res.statusCode = 401
            res.end(
              JSON.stringify({
                error: 'invalid_client',
                error_description: 'sensitive-server-detail'
              })
            )
          } else
            res.end(
              JSON.stringify({
                access_token: 'fixture-access-token',
                expires_in: 2
              })
            )
        } else if (req.url!.startsWith('/folders/folders/@item')) {
          if (mode === 'expiry')
            setTimeout(() => res.end(JSON.stringify({ id: 'parent' })), 1400)
          else res.end(JSON.stringify({ id: 'parent' }))
        } else {
          res.statusCode = 500
          res.end(
            JSON.stringify({
              message:
                'sensitive-server-detail fixture-secret fixture-access-token'
            })
          )
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as any).port}`
    fs.mkdirSync(path.join(dir, 'sasjs'))
    fs.writeFileSync(
      path.join(dir, 'sasjs/sasjsconfig.json'),
      JSON.stringify({
        targets: [
          {
            name: 'demo',
            serverType: 'SASVIYA',
            serverUrl: url,
            appLoc: '/Public/test'
          }
        ]
      })
    )
  })
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function invoke(extraEnv: Record<string, string>) {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: process.env.TMPDIR,
      TS_NODE_PROJECT: path.join(root, 'tsconfig.json'),
      LOG_LEVEL: 'Debug',
      ...extraEnv
    }
    if (adapterEntry) env.SASJS_TEST_ADAPTER_ENTRY = adapterEntry
    return new Promise<{
      code: number | null
      output: string
      signal: NodeJS.Signals | null
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '-r',
          require.resolve('ts-node/register/transpile-only'),
          path.join(__dirname, 'folderCreate.fixture.cjs')
        ],
        { cwd: dir, env, detached: process.platform !== 'win32' }
      )
      let output = ''
      const timer = setTimeout(() => {
        if (process.platform !== 'win32' && child.pid)
          process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      }, 15000)
      child.stdout.on('data', (x) => {
        output += x
      })
      child.stderr.on('data', (x) => {
        output += x
      })
      child.on('error', reject)
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        resolve({ code, output, signal })
      })
    })
  }

  it('returns failure for an actual adapter folder error without printing its body', async () => {
    const result = await invoke({ ACCESS_TOKEN: 'fixture-access-token' })
    expect(result.signal).toBeNull()
    expect(calls.some((x) => x.url.startsWith('/folders/folders?'))).toBe(true)
    expect(result.code).not.toBe(0)
    expect(result.output).not.toContain('sensitive-server-detail')
    expect(result.output).not.toContain('fixture-access-token')
    expect(result.output).not.toContain('successfully created')
  })

  // Published adapter 6.2.1 lacks the provider; run automatically once upgraded,
  // or set SASJS_TEST_ADAPTER_ENTRY to a compatible local build.
  ;(hasProvider ? it : it.skip)(
    'returns failure when a client token expires and renewal is refused',
    async () => {
      mode = 'expiry'
      const result = await invoke({
        GRANT_TYPE: 'client_credentials',
        CLIENT: 'fixture-client',
        SECRET: 'fixture-secret'
      })
      expect(result.signal).toBeNull()
      if (!calls.length) throw new Error(result.output)
      expect(calls.map((x) => x.url.split('?')[0])).toEqual([
        '/SASLogon/oauth/token',
        '/folders/folders/@item',
        '/SASLogon/oauth/token'
      ])
      expect(calls[1].auth).toBe('Bearer fixture-access-token')
      expect(
        calls
          .filter((x) => x.url === '/SASLogon/oauth/token')
          .map((x) => x.body)
      ).toEqual([
        'grant_type=client_credentials',
        'grant_type=client_credentials'
      ])
      for (const request of calls.filter(
        (x) => x.url === '/SASLogon/oauth/token'
      ))
        expect(request.auth).toBe(
          `Basic ${Buffer.from('fixture-client:fixture-secret').toString('base64')}`
        )
      expect(result.code).not.toBe(0)
      for (const secret of [
        'fixture-client',
        'fixture-secret',
        'fixture-access-token',
        Buffer.from('fixture-client:fixture-secret').toString('base64'),
        'sensitive-server-detail'
      ])
        expect(result.output).not.toContain(secret)
      expect(result.output).not.toContain('successfully created')
    },
    20000
  )
})
