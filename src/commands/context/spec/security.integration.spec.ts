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

describe('folder and context process security', () => {
  let dir: string, server: http.Server, url: string
  let mode:
    | 'error'
    | 'renewal'
    | 'renewal-success'
    | 'forbidden'
    | 'unauthorized'
    | 'mixed'
    | 'success'
    | 'job-forbidden'
    | 'malformed'
  let calls: { url: string; auth?: string; body: string }[]
  const jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.sig`
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-security-'))
    calls = []
    mode = 'error'
    let tokens = 0
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => {
        body += c
      })
      req.on('end', () => {
        calls.push({ url: req.url!, auth: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        const pathname = new URL(req.url!, 'http://localhost').pathname
        if (pathname === '/SASLogon/oauth/token') {
          tokens++
          if (mode === 'renewal' && tokens === 3) {
            res.writeHead(401)
            res.end(
              JSON.stringify({
                error: 'invalid_client',
                error_description: 'server-secret'
              })
            )
          } else
            res.end(
              JSON.stringify({ access_token: 'fixture-token', expires_in: 2 })
            )
        } else if (mode === 'malformed' && pathname === '/compute/contexts') {
          res.end('{}')
        } else if (
          mode === 'mixed' &&
          pathname === '/compute/contexts' &&
          req.url!.includes('limit=')
        ) {
          res.end(
            JSON.stringify({
              items: [
                { id: 'id1', name: 'Test', createdBy: 'test', version: 1 },
                { id: 'id2', name: 'Second', createdBy: 'test', version: 1 }
              ]
            })
          )
        } else if (
          mode !== 'error' &&
          pathname === '/compute/contexts' &&
          req.url!.includes('limit=')
        ) {
          const send = () =>
            res.end(
              JSON.stringify({
                items: [
                  { id: 'id1', name: 'Test', createdBy: 'test', version: 1 }
                ]
              })
            )
          if (mode === 'renewal' || mode === 'renewal-success')
            setTimeout(send, 2000)
          else send()
        } else if (
          mode !== 'error' &&
          (pathname === '/compute/contexts' ||
            pathname === '/compute/contexts/id1')
        ) {
          res.end(
            JSON.stringify({
              items: [
                { id: 'id1', name: 'Test', createdBy: 'test', version: 1 }
              ]
            })
          )
        } else if (
          (mode === 'success' ||
            mode === 'renewal-success' ||
            mode === 'job-forbidden') &&
          pathname === '/compute/contexts/id1/sessions'
        ) {
          res.end(
            JSON.stringify({
              id: 's',
              state: 'idle',
              links: [{ rel: 'state', href: '/session-state' }],
              creationTimeStamp: new Date().toISOString(),
              attributes: { sessionInactiveTimeout: 900 }
            })
          )
        } else if (
          (mode === 'success' ||
            mode === 'renewal-success' ||
            mode === 'job-forbidden') &&
          pathname === '/compute/sessions/s/jobs' &&
          req.method === 'POST'
        ) {
          if (mode === 'job-forbidden') {
            res.writeHead(403)
            res.end(JSON.stringify({ message: 'server-secret' }))
          } else
            res.end(
              JSON.stringify({
                id: 'j',
                links: [{ rel: 'state', href: '/job-state?server-secret' }]
              })
            )
        } else if (
          (mode === 'success' || mode === 'renewal-success') &&
          pathname === '/job-state'
        ) {
          res.setHeader('content-type', 'text/plain')
          res.end('completed')
        } else if (
          (mode === 'success' || mode === 'renewal-success') &&
          pathname === '/compute/sessions/s/jobs/j'
        ) {
          res.end(
            JSON.stringify({
              id: 'j',
              links: [{ rel: 'log', href: '/job-log' }],
              logStatistics: { lineCount: 1 }
            })
          )
        } else if (
          (mode === 'success' || mode === 'renewal-success') &&
          pathname === '/job-log/content'
        ) {
          res.end(JSON.stringify({ items: [{ line: 'SYSUSERID=service' }] }))
        } else if (
          (mode === 'success' ||
            mode === 'renewal-success' ||
            mode === 'job-forbidden') &&
          req.method === 'DELETE'
        ) {
          res.end('{}')
        } else {
          res.statusCode =
            mode === 'forbidden' ||
            (mode === 'mixed' &&
              calls.filter((c) => c.url.includes('/sessions')).length === 1)
              ? 403
              : mode === 'unauthorized' || mode === 'mixed'
                ? 401
                : 500
          res.end(
            JSON.stringify({
              message: 'server-secret fixture-secret fixture-token'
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
            appLoc: '/Public/test',
            contextName: 'Test'
          }
        ]
      })
    )
    fs.writeFileSync(
      path.join(dir, 'context.json'),
      JSON.stringify({ name: 'Test' })
    )
  })
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  async function invoke(
    args: string[],
    env: Record<string, string> = { ACCESS_TOKEN: jwt, REFRESH_TOKEN: jwt },
    selectedAdapter = adapterEntry
  ) {
    const resolvedAdapter = selectedAdapter
      ? fs.realpathSync(require.resolve(path.resolve(selectedAdapter)))
      : undefined
    const entryDirectory = resolvedAdapter && path.dirname(resolvedAdapter)
    const adapterBuild =
      entryDirectory && path.basename(entryDirectory) === 'node'
        ? path.dirname(entryDirectory)
        : entryDirectory
    // ts-node matches forward-slash paths relative to TS_NODE_PROJECT's directory.
    // Ignore the real build root, not just node/index.js: it imports ../index.js.
    const relativeBuild =
      adapterBuild &&
      path.relative(root, adapterBuild).split(path.sep).join('/')
    const escapedBuild = relativeBuild?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return await new Promise<{
      code: number | null
      signal: NodeJS.Signals | null
      output: string
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '-r',
          require.resolve('ts-node/register/transpile-only'),
          path.join(__dirname, 'security.fixture.cjs')
        ],
        {
          cwd: dir,
          detached: process.platform !== 'win32',
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            TMPDIR: process.env.TMPDIR,
            TS_NODE_PROJECT: path.join(root, 'tsconfig.json'),
            TS_NODE_IGNORE: escapedBuild
              ? `(?:^|/)node_modules/|^${escapedBuild}/`
              : '(?:^|/)node_modules/',
            LOG_LEVEL: 'Debug',
            TEST_ARGS: JSON.stringify([...args, '-t', 'demo']),
            ...(resolvedAdapter
              ? { SASJS_TEST_ADAPTER_ENTRY: resolvedAdapter }
              : {}),
            ...env
          }
        }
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
        resolve({ code, signal, output })
      })
    })
  }
  function safe(result: {
    code: number | null
    signal: NodeJS.Signals | null
    output: string
  }) {
    expect(result.signal).toBeNull()
    expect(result.code).not.toBe(0)
    for (const secret of [
      'server-secret',
      'fixture-secret',
      'fixture-token',
      jwt,
      Buffer.from('fixture-client:fixture-secret').toString('base64')
    ])
      expect(result.output).not.toContain(secret)
  }
  it.each([
    [['folder', 'delete', '/Public/test'], 'deleteFolder'],
    [['folder', 'list', '/Public/test'], 'listFolder'],
    [['context', 'create', '-s', 'context.json'], 'createComputeContext'],
    [['context', 'delete', 'Test'], 'deleteComputeContext'],
    [['context', 'edit', 'Test', '-s', 'context.json'], 'editComputeContext'],
    [['context', 'export', 'Test'], 'getComputeContextByName'],
    [['context', 'export', 'Test'], 'getComputeContextById'],
    [['context', 'list'], 'getContextAccessResults']
  ])('hides credential-bearing errors in %s (%s)', async (args, method) => {
    const result = await invoke(args, {
      ACCESS_TOKEN: jwt,
      REFRESH_TOKEN: jwt,
      TEST_INJECT: method
    })
    safe(result)
  })
  it.each([
    [['folder', 'delete', '/Public/test'], 'deleteFolder'],
    [['context', 'create', '-s', 'context.json'], 'createComputeContext'],
    [['context', 'delete', 'Test'], 'deleteComputeContext'],
    [['context', 'edit', 'Test', '-s', 'context.json'], 'editComputeContext'],
    [['context', 'export', 'Test'], 'getComputeContextByName'],
    [['context', 'export', 'Test'], 'getComputeContextById'],
    [['context', 'list'], 'getContextAccessResults']
  ])('fails on empty adapter response for %s (%s)', async (args, method) => {
    const result = await invoke(args, {
      ACCESS_TOKEN: jwt,
      REFRESH_TOKEN: jwt,
      TEST_INJECT: method,
      TEST_INJECT_UNDEFINED: '1'
    })
    safe(result)
  })
  ;(hasProvider ? it : it.skip)(
    'fails when token renewal fails inside the executable-context probe',
    async () => {
      mode = 'renewal'
      const result = await invoke(['context', 'list'], {
        GRANT_TYPE: 'client_credentials',
        CLIENT: 'fixture-client',
        SECRET: 'fixture-secret'
      })
      expect(
        calls.filter((c) => c.url === '/SASLogon/oauth/token')
      ).toHaveLength(3)
      expect(calls.some((c) => c.url.includes('/compute/contexts'))).toBe(true)
      expect(calls.find((c) => c.url.includes('/compute/contexts'))?.auth).toBe(
        'Bearer fixture-token'
      )
      safe(result)
      expect(result.output).not.toContain('Inaccessible contexts:')
    },
    20000
  )
  ;(hasProvider ? it : it.skip)(
    'renews expired client tokens during a successful probe',
    async () => {
      mode = 'renewal-success'
      const result = await invoke(['context', 'list'], {
        GRANT_TYPE: 'client_credentials',
        CLIENT: 'fixture-client',
        SECRET: 'fixture-secret'
      })
      expect(result.code).toBe(0)
      expect(result.output).toContain('Accessible contexts:')
      expect(
        calls.filter((c) => c.url === '/SASLogon/oauth/token').length
      ).toBeGreaterThanOrEqual(3)
      expect(result.output).not.toContain('fixture-secret')
      expect(result.output).not.toContain('fixture-token')
    },
    20000
  )
  const adapterLayouts = [
    ['external', 'node/index.js'],
    ['external', 'index.js'],
    ['external', 'node'],
    ['external', '.'],
    ['package', 'node/index.js'],
    ['package', 'index.js'],
    ['package', 'node'],
    ['package', '.']
  ]
  ;(adapterEntry ? it.each(adapterLayouts) : it.skip.each(adapterLayouts))(
    'reports session 403 correctly for %s adapter layout entry %s',
    async (layout, entry) => {
      mode = 'forbidden'
      const resolved = fs.realpathSync(require.resolve(adapterEntry!))
      const parent = path.dirname(resolved)
      const build =
        path.basename(parent) === 'node' ? path.dirname(parent) : parent
      const link =
        layout === 'external'
          ? path.join(dir, 'adapter.+[link]')
          : path.join(dir, 'package', '@sasjs', 'adapter')
      fs.mkdirSync(path.dirname(link), { recursive: true })
      if (layout === 'external') fs.symlinkSync(build, link, 'dir')
      else fs.cpSync(build, link, { recursive: true })
      const result = await invoke(
        ['context', 'list'],
        {
          ACCESS_TOKEN: jwt,
          REFRESH_TOKEN: jwt,
          NODE_PATH: path.join(path.dirname(build), 'node_modules')
        },
        path.join(link, entry)
      )
      expect(calls.some((c) => c.url.includes('/id1/sessions'))).toBe(true)
      expect(result.signal).toBeNull()
      expect(result.code).toBe(0)
      expect(result.output).toContain('Inaccessible contexts:')
      expect(result.output).not.toContain('server-secret')
    }
  )
  ;(hasProvider ? it : it.skip)(
    'reports a context denied by the server as inaccessible with legacy tokens',
    async () => {
      mode = 'forbidden'
      const result = await invoke(['context', 'list'])
      expect(result.signal).toBeNull()
      expect(result.code).toBe(0)
      if (!calls.some((c) => c.url.includes('/sessions')))
        throw new Error(JSON.stringify({ calls, output: result.output }))
      expect(result.output).toContain('Inaccessible contexts:')
      expect(result.output).not.toContain('server-secret')
    }
  )
  ;(hasProvider ? it : it.skip)(
    'fails when any later probe fails after an inaccessible context',
    async () => {
      mode = 'mixed'
      const result = await invoke(['context', 'list'])
      expect(calls.some((c) => c.url.includes('/id1/sessions'))).toBe(true)
      expect(calls.some((c) => c.url.includes('/id2/sessions'))).toBe(true)
      safe(result)
      expect(result.output).not.toContain('Inaccessible contexts:')
    }
  )
  ;(hasProvider ? it : it.skip)(
    'lists an accessible log-only context without requesting webout',
    async () => {
      mode = 'success'
      const result = await invoke(['context', 'list'])
      expect(result.code).toBe(0)
      expect(result.output).toContain('Accessible contexts:')
      expect(result.output).not.toContain('server-secret')
      expect(calls.some((c) => c.url.includes('_webout'))).toBe(false)
      expect(calls.some((c) => c.url === '/compute/sessions/s')).toBe(true)
    }
  )
  ;(hasProvider ? it : it.skip)(
    'treats job-stage 403 as an error',
    async () => {
      mode = 'job-forbidden'
      const result = await invoke(['context', 'list'])
      expect(calls.some((c) => c.url === '/compute/sessions/s/jobs')).toBe(true)
      safe(result)
      expect(result.output).not.toContain('Inaccessible contexts:')
    }
  )
  ;(hasProvider ? it : it.skip)(
    'rejects malformed server listing',
    async () => {
      mode = 'malformed'
      const result = await invoke(['context', 'list'])
      safe(result)
      expect(result.output).not.toContain('Accessible contexts:')
    }
  )
  ;(!hasProvider ? it : it.skip)(
    'fails closed with the published legacy adapter',
    async () => {
      mode = 'forbidden'
      const result = await invoke(['context', 'list'])
      safe(result)
      expect(calls.some((c) => c.url.includes('/sessions'))).toBe(false)
    }
  )
  ;(hasProvider ? it : it.skip)(
    'fails rather than calling a rejected bearer an inaccessible context',
    async () => {
      mode = 'unauthorized'
      const result = await invoke(['context', 'list'])
      if (!calls.some((c) => c.url.includes('/sessions')))
        throw new Error(JSON.stringify({ calls, output: result.output }))
      safe(result)
      expect(result.output).not.toContain('Inaccessible contexts:')
    }
  )
})
