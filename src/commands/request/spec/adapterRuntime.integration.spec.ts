import * as http from 'http'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { ServerType, Target } from '@sasjs/utils'
import { runSasJob } from '../request'
import { runTest } from '../../testing/test'
import { executeJobViya } from '../../job/internal/execute/viya'
import { executeFlow } from '../../flow/internal/executeFlow'
import { runSasCode } from '../../run/run'
import * as config from '../../../utils/config'
import { getSASjs, getAuthConfig } from '../../../utils/config'
import { setConstants } from '../../../utils/setConstants'

// The facade and deep import must share the refresh-coordination module.
// Check Jest's resolved paths, so a partial moduleNameMapper fails immediately.
const facadePath = fs.realpathSync(require.resolve('@sasjs/adapter/node'))
const tokenPath = fs.realpathSync(
  require.resolve('@sasjs/adapter/auth/getTokens')
)
const expectedTokenPath = fs.realpathSync(
  path.join(path.dirname(facadePath), '..', 'auth', 'getTokens.js')
)
if (tokenPath !== expectedTokenPath)
  throw new Error(
    `Mixed adapter builds: facade ${facadePath}; getTokens ${tokenPath}; expected ${expectedTokenPath}`
  )

describe('CLI runtime with real adapter and loopback HTTP', () => {
  let server: http.Server, dir: string, target: Target
  let requests: { url: string; authorization?: string; body: string }[]
  let tokens: number, polls: number
  let auth: any
  let expireDuringPoll: (() => void) | undefined
  let saved: any

  const renewedComputeBearer = () => {
    const pollBearers = requests
      .filter((r) => r.url.startsWith('/job-state'))
      .map((r) => r.authorization)
    expect(pollBearers).toHaveLength(2)
    expect(pollBearers[0]).toMatch(/^Bearer client-token-\d+$/)
    expect(pollBearers[1]).toMatch(/^Bearer client-token-\d+$/)
    expect(pollBearers[1]).not.toBe(pollBearers[0])
    const tokenRequests = requests.filter(
      (r) => r.url === '/SASLogon/oauth/token'
    )
    expect(tokenRequests.length).toBeGreaterThan(0)
    expect(
      tokenRequests.every(
        (r) =>
          r.body.includes('client_credentials') &&
          !r.body.includes('refresh_token')
      )
    ).toBe(true)
    return pollBearers[1]
  }

  beforeEach(async () => {
    requests = []
    tokens = 0
    polls = 0
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (part) => (body += part))
      req.on('end', () => {
        const url = req.url!
        requests.push({ url, authorization: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        if (url === '/SASLogon/oauth/token') {
          tokens++
          res.end(
            JSON.stringify({
              access_token: `client-token-${tokens}`,
              expires_in: 3600,
              ...(body.includes('refresh_token')
                ? {
                    refresh_token: `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400, id: 'rotated' })).toString('base64url')}.signature`
                  }
                : {})
            })
          )
        } else if (url.startsWith('/folders/folders/@item'))
          res.end(JSON.stringify({ id: 'folder', memberCount: 1 }))
        else if (url.startsWith('/folders/folders/folder/members'))
          res.end(
            JSON.stringify({
              items: [
                {
                  name: 'job',
                  contentType: 'jobDefinition',
                  uri: '/definition',
                  links: [{ rel: 'getResource', href: '/definition' }]
                }
              ]
            })
          )
        else if (url === '/definition')
          res.end(JSON.stringify({ code: 'data _null_; run;' }))
        else if (url.startsWith('/compute/contexts?'))
          res.end(JSON.stringify({ items: [{ id: 'ctx', name: 'ctx' }] }))
        else if (url === '/compute/contexts/ctx/sessions')
          res.end(
            JSON.stringify({
              id: 's',
              state: 'idle',
              creationTimeStamp: new Date().toISOString(),
              attributes: { sessionInactiveTimeout: 3600 },
              links: [{ rel: 'state', href: '/session-state' }]
            })
          )
        else if (url === '/compute/sessions/s/variables/SYSJOBID')
          res.end(JSON.stringify({ value: '123' }))
        else if (url === '/compute/sessions/s/jobs')
          res.end(
            JSON.stringify({
              id: 'j',
              links: [
                { rel: 'state', href: '/job-state' },
                { rel: 'self', href: '/compute/sessions/s/jobs/j' }
              ]
            })
          )
        else if (url.startsWith('/job-state')) {
          polls++
          if (polls === 1) expireDuringPoll?.()
          res.setHeader('content-type', 'text/plain')
          res.end(polls === 1 ? 'running' : 'completed')
        } else if (url === '/compute/sessions/s/jobs/j') {
          res.end(
            JSON.stringify({
              id: 'j',
              state: 'completed',
              links: [{ rel: 'log', method: 'GET', href: '/compute-log' }],
              logStatistics: { lineCount: 1 }
            })
          )
        } else if (url.startsWith('/compute-log')) {
          if (req.headers.authorization !== `Bearer client-token-${tokens}`) {
            res.statusCode = 401
            res.end(JSON.stringify({ error: 'stale bearer' }))
          } else
            res.end(JSON.stringify({ items: [{ line: 'NOTE: log fetched' }] }))
        } else if (url === '/compute/sessions/s/filerefs/_webout/content')
          res.end(JSON.stringify({ ok: true }))
        else if (url === '/compute/sessions/s') res.end('{}')
        else if (url.startsWith('/SASJobExecution/'))
          res.end(JSON.stringify({ ok: true }))
        else if (url.startsWith('/jobExecution/jobs?_action=wait'))
          res.end(
            JSON.stringify({
              id: 'jes',
              links: [
                { rel: 'state', href: '/jes-state' },
                { rel: 'self', href: '/jobExecution/jobs/jes' }
              ]
            })
          )
        else if (url.startsWith('/jes-state')) {
          polls++
          if (polls === 1) expireDuringPoll?.()
          res.setHeader('content-type', 'text/plain')
          res.end(polls === 1 && auth ? 'running' : 'completed')
        } else if (url === '/jobExecution/jobs/jes')
          res.end(
            JSON.stringify({
              results: { '_webout.json': '/output' },
              links: []
            })
          )
        else if (url === '/output/content')
          res.end(
            JSON.stringify({
              test_results: [{ TEST_RESULT: 'PASS', TEST_DESCRIPTION: 'ok' }]
            })
          )
        else {
          res.statusCode = 404
          res.end(JSON.stringify({ error: `unhandled ${url}` }))
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-adapter-runtime-'))
    saved = {
      project: process.projectDir,
      current: process.currentDir,
      constants: process.sasjsConstants,
      logger: process.logger
    }
    process.projectDir = process.currentDir = dir
    process.logger = {
      info() {},
      warn() {},
      error() {},
      success() {},
      log() {},
      table() {}
    } as any
    target = new Target({
      name: 'integration',
      serverType: ServerType.SasViya,
      serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      appLoc: '/app',
      contextName: 'ctx'
    })
    fs.mkdirSync(path.join(dir, 'sasjs'))
    fs.writeFileSync(
      path.join(dir, 'sasjs', 'sasjsconfig.json'),
      JSON.stringify({ targets: [target.toJson()] })
    )
    fs.writeFileSync(
      path.join(dir, '.env.integration'),
      'CLIENT=client\nSECRET=secret\nGRANT_TYPE=client_credentials\n'
    )
    await setConstants()
    auth = undefined
    expireDuringPoll = undefined
  })
  afterEach(async () => {
    process.projectDir = saved.project
    process.currentDir = saved.current
    process.sasjsConstants = saved.constants
    process.logger = saved.logger
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('runs a web request using the CLI-resolved client grant', async () => {
    auth = await getAuthConfig(target)
    fs.writeFileSync(
      path.join(dir, 'request.json'),
      JSON.stringify({ useComputeApi: null, debug: false })
    )
    expect(
      await runSasJob(
        target,
        true,
        '/app/job',
        undefined,
        'request.json',
        auth,
        undefined,
        undefined,
        'output.json'
      )
    ).toBe(true)
    // Adapter owns its token lifetime state and may mint its own initial token.
    expect(
      requests
        .filter((r) => r.url.startsWith('/folders/'))
        .map((r) => r.authorization)
    ).toEqual(['Bearer client-token-2', 'Bearer client-token-2'])
    expect(
      requests.find((r) => r.url.startsWith('/SASJobExecution/'))?.authorization
    ).toBe('Bearer client-token-2')
    expect(tokens).toBe(2)
  })

  it('renews a client token during polling at its real short TTL', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    expireDuringPoll = () => clock.mockReturnValue(1000000 + 25000)
    // Force a 20 second TTL without sleeping. Expiry belongs to the minted token,
    // not to a fabricated JWT and not to a fixed one-hour fallback.
    server.removeAllListeners('request')
    const seen: string[] = []
    let resultBearer: string | undefined
    server.on('request', (req, res) => {
      seen.push(req.url!)
      res.setHeader('content-type', 'application/json')
      if (req.url === '/SASLogon/oauth/token') {
        tokens++
        res.end(
          JSON.stringify({ access_token: `short-${tokens}`, expires_in: 20 })
        )
      } else if (req.url === '/jobExecution/jobs?_action=wait') {
        res.end(
          JSON.stringify({
            id: 'j',
            links: [
              { rel: 'state', href: '/state' },
              { rel: 'self', href: '/jobExecution/jobs/j' }
            ]
          })
        )
      } else if (req.url?.startsWith('/state')) {
        polls++
        if (polls === 1) expireDuringPoll?.()
        res.setHeader('content-type', 'text/plain')
        res.end(polls === 1 ? 'running' : 'completed')
      } else if (req.url === '/jobExecution/jobs/j') {
        resultBearer = req.headers.authorization
        res.end(
          JSON.stringify({ results: { '_webout.json': '/output' }, links: [] })
        )
      } else if (req.url === '/output/content') {
        res.end(
          JSON.stringify({
            test_results: [{ TEST_RESULT: 'PASS', TEST_DESCRIPTION: 'ok' }]
          })
        )
      } else if (req.url?.startsWith('/folders/folders/@item'))
        res.end(JSON.stringify({ id: 'folder', memberCount: 1 }))
      else if (req.url?.startsWith('/folders/folders/folder/members'))
        res.end(
          JSON.stringify({
            items: [
              {
                name: 'job',
                links: [{ rel: 'getResource', href: '/definition' }]
              }
            ]
          })
        )
      else if (req.url === '/definition') res.end('{}')
      else {
        res.statusCode = 404
        res.end('{}')
      }
      req.resume()
    })
    fs.writeFileSync(
      path.join(dir, 'flow.json'),
      JSON.stringify({ tests: ['job.sas'] })
    )
    const original = config.getAuthConfig
    jest.spyOn(config, 'getAuthConfig').mockImplementation(async (t) => {
      auth = await original(t)
      return auth
    })
    await runTest(target, [], 'results', 'flow.json')
    expect(tokens).toBe(3)
    expect(resultBearer).toBe('Bearer short-3')
    expect(seen).toContain('/jobExecution/jobs/j')
  })

  it('reacquires an expired opaque client token across CLI invocations', async () => {
    const now = jest.spyOn(Date, 'now')
    now.mockReturnValue(1000000)
    expect((await getAuthConfig(target)).access_token).toBe('client-token-1')
    now.mockReturnValue(1000000 + 4000000)
    expect((await getAuthConfig(target)).access_token).toBe('client-token-2')
    expect(tokens).toBe(2)
  })

  it('runs CLI tests through the JES adapter using the client grant', async () => {
    fs.writeFileSync(
      path.join(dir, 'flow.json'),
      JSON.stringify({ tests: ['job.sas'] })
    )
    await runTest(target, [], 'results', 'flow.json')
    expect(
      requests.find((r) => r.url.startsWith('/jobExecution/jobs?_action=wait'))
        ?.authorization
    ).toBe('Bearer client-token-2')
    expect(
      JSON.parse(
        fs.readFileSync(path.join(dir, 'results', 'testResults.json'), 'utf8')
      ).tests_that_pass
    ).toMatch(/^1\/1/)
  })

  it('uses the renewed bearer when fetching JES results after a long test', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    expireDuringPoll = () => clock.mockReturnValue(5000000)
    const original = config.getAuthConfig
    jest
      .spyOn(config, 'getAuthConfig')
      .mockImplementation(async (t: Target) => {
        auth = await original(t)
        return auth
      })
    fs.writeFileSync(
      path.join(dir, 'flow.json'),
      JSON.stringify({ tests: ['job.sas'] })
    )
    await runTest(target, [], 'results', 'flow.json', true)
    expect(tokens).toBe(3)
    expect(requests.map((r) => [r.url, r.authorization])).toContainEqual([
      '/jobExecution/jobs/jes',
      'Bearer client-token-3'
    ])
  })

  it('runs a flow through compute and renews its client token during polling', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    expireDuringPoll = () => clock.mockReturnValue(5000000)
    auth = await getAuthConfig(target)
    const flow: any = {
      name: 'wave',
      jobs: [{ location: '/app/job', macroVars: { key: 'value' } }]
    }
    const result = await executeFlow(
      flow,
      getSASjs(target),
      { maxPollCount: 2, pollInterval: 1, logFolderPath: dir },
      target,
      auth,
      path.join(dir, 'flow.csv')
    )
    expect(result.jobStatus).toBe(true)
    expect(flow.jobs[0].status).toBe('success')
    expect(
      requests.find((r) => r.url.startsWith('/compute-log?'))?.authorization
    ).toBe(`Bearer client-token-${tokens}`)
    expect(fs.readdirSync(dir).some((file) => file.endsWith('.log'))).toBe(true)
    expect(
      requests.find((r) => r.url === '/compute/sessions/s/jobs/j')
        ?.authorization
    ).toBe(renewedComputeBearer())
    expect(
      JSON.parse(
        requests.find((r) => r.url === '/compute/sessions/s/jobs')!.body
      ).variables.key
    ).toBe('value')
  })

  it('does not race a flow log refresh with another job polling a rotating token', async () => {
    const jwt = (exp: number, id: string) =>
      `e30.${Buffer.from(JSON.stringify({ exp, id })).toString('base64url')}.signature`
    const originalRefresh = jwt(
      Math.floor(Date.now() / 1000) + 86400,
      'initial'
    )
    auth = {
      client: 'user-client',
      secret: 'user-secret',
      access_token: jwt(Math.floor(Date.now() / 1000) + 3600, 'initial'),
      refresh_token: originalRefresh
    }
    fs.writeFileSync(
      path.join(dir, '.env.integration'),
      'CLIENT=user-client\nSECRET=user-secret\n'
    )
    let submitted = 0,
      secondPolls = 0
    const refreshBodies: string[] = []
    const cliLogBearers: string[] = []
    const deletedSessions: string[] = []
    server.removeAllListeners('request')
    server.on('request', (req, res) => {
      let body = ''
      req.on('data', (part) => (body += part))
      req.on('end', () => {
        const url = req.url!
        res.setHeader('content-type', 'application/json')
        if (url === '/SASLogon/oauth/token') {
          refreshBodies.push(body)
          const index = refreshBodies.length
          setTimeout(() => {
            if (index > 1) {
              res.statusCode = 400
              res.end('{"error":"invalid_grant"}')
              return
            }
            res.end(
              JSON.stringify({
                access_token: jwt(Math.floor(Date.now() / 1000) + 3600, 'new'),
                refresh_token: jwt(Math.floor(Date.now() / 1000) + 86400, 'new')
              })
            )
          }, 150)
        } else if (url.startsWith('/folders/folders/@item'))
          res.end('{"id":"folder","memberCount":1}')
        else if (url.startsWith('/folders/folders/folder/members'))
          res.end(
            JSON.stringify({
              items: [
                {
                  name: 'job',
                  contentType: 'jobDefinition',
                  uri: '/definition',
                  links: [{ rel: 'getResource', href: '/definition' }]
                }
              ]
            })
          )
        else if (url === '/definition') res.end('{"code":"data _null_; run;"}')
        else if (url.startsWith('/compute/contexts?'))
          res.end('{"items":[{"id":"ctx","name":"ctx"}]}')
        else if (url === '/compute/contexts/ctx/sessions')
          res.end(
            JSON.stringify({
              id: 's',
              state: 'idle',
              creationTimeStamp: new Date().toISOString(),
              attributes: { sessionInactiveTimeout: 3600 },
              links: [{ rel: 'state', href: '/session-state' }]
            })
          )
        else if (url === '/compute/sessions/s/variables/SYSJOBID')
          res.end('{"value":"123"}')
        else if (req.method === 'DELETE' && url === '/compute/sessions/s') {
          deletedSessions.push(url)
          res.end('{}')
        } else if (url === '/compute/sessions/s/jobs') {
          const id = ++submitted
          res.end(
            JSON.stringify({
              id: String(id),
              links: [
                { rel: 'state', href: `/state/${id}` },
                { rel: 'self', href: `/compute/sessions/s/jobs/${id}` }
              ]
            })
          )
        } else if (url.startsWith('/state/')) {
          res.setHeader('content-type', 'text/plain')
          if (url.startsWith('/state/2') && ++secondPolls === 1)
            setTimeout(() => res.end('running'), 80)
          else res.end('completed')
        } else if (/^\/compute\/sessions\/s\/jobs\/[12]$/.test(url)) {
          const id = url.slice(-1)
          res.end(
            JSON.stringify({
              id,
              state: 'completed',
              links: [{ rel: 'log', method: 'GET', href: `/log/${id}` }],
              logStatistics: { lineCount: 1 }
            })
          )
        } else if (url.startsWith('/log/')) {
          if (url.startsWith('/log/1/content'))
            auth.access_token = jwt(1, 'expired')
          if (!url.includes('/content'))
            cliLogBearers.push(req.headers.authorization || '')
          res.end(JSON.stringify({ items: [{ line: 'NOTE: log fetched' }] }))
        } else {
          res.statusCode = 404
          res.end('{}')
        }
      })
    })
    const flow: any = {
      name: 'race',
      jobs: [{ location: '/app/job' }, { location: '/app/job' }]
    }
    const result = await executeFlow(
      flow,
      getSASjs(target),
      { maxPollCount: 4, pollInterval: 1, logFolderPath: dir },
      target,
      auth,
      path.join(dir, 'race.csv')
    )
    expect(deletedSessions).toContain('/compute/sessions/s')
    expect(result.jobStatus).toBe(true)
    expect(flow.jobs.map((j: any) => j.status)).toEqual(['success', 'success'])
    expect(refreshBodies).toHaveLength(1)
    expect(refreshBodies[0]).toContain(originalRefresh)
    expect(
      require('dotenv').parse(
        fs.readFileSync(path.join(dir, '.env.integration'))
      ).REFRESH_TOKEN
    ).toBe(auth.refresh_token)
    expect(cliLogBearers).toEqual([
      `Bearer ${auth.access_token}`,
      `Bearer ${auth.access_token}`
    ])
    expect(
      fs.readdirSync(dir).filter((file) => file.endsWith('.log'))
    ).toHaveLength(2)
  })

  it('runs a compute API request with the client grant', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    expireDuringPoll = () => clock.mockReturnValue(5000000)
    auth = await getAuthConfig(target)
    expect(
      await runSasJob(
        target,
        true,
        '/app/job',
        undefined,
        undefined,
        auth,
        undefined,
        undefined,
        'output.json'
      )
    ).toBe(true)
    expect(
      requests.find(
        (r) => r.url === '/compute/sessions/s/filerefs/_webout/content'
      )?.authorization
    ).toBe(renewedComputeBearer())
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'output.json'), 'utf8'))
    ).toEqual({ ok: true })
  })

  it('runs SAS code via the compute API with client credentials', async () => {
    // No mid-run mutation: getSASjsAndAuthConfig creates the auth object internally.
    fs.writeFileSync(path.join(dir, 'script.sas'), 'data _null_; run;')
    await runSasCode(target, 'script.sas', false, path.join(dir, 'script.log'))
    expect(
      requests.find((r) => r.url === '/compute/sessions/s/jobs')?.authorization
    ).toBe('Bearer client-token-2')
    expect(fs.existsSync(path.join(dir, 'script.log'))).toBe(true)
  })

  it('persists a rotating user refresh and fetches the post-poll job log with that identity', async () => {
    const jwt = (exp: number) =>
      `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.signature`
    fs.writeFileSync(
      path.join(dir, '.env.integration'),
      'CLIENT=user-client\nSECRET=user-secret\n'
    )
    auth = {
      client: 'user-client',
      secret: 'user-secret',
      access_token: jwt(Math.floor(Date.now() / 1000) + 3600),
      refresh_token: jwt(Math.floor(Date.now() / 1000) + 86400)
    }
    expireDuringPoll = () => {
      auth.access_token = jwt(1)
    }
    jest.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const result = await executeJobViya(
      getSASjs(target),
      auth,
      '/app/job',
      target,
      false,
      false,
      path.join(dir, 'user.log'),
      undefined,
      false,
      undefined,
      false
    )
    expect(result).toBe(true)
    expect(
      requests.find((r) => r.url.startsWith('/compute-log?'))?.authorization
    ).toBe('Bearer client-token-1')
    expect(
      require('dotenv').parse(
        fs.readFileSync(path.join(dir, '.env.integration'))
      ).REFRESH_TOKEN
    ).toBe(auth.refresh_token)
    expect(
      JSON.parse(
        Buffer.from(auth.refresh_token.split('.')[1], 'base64url').toString()
      ).id
    ).toBe('rotated')
    expect(fs.readFileSync(path.join(dir, 'user.log'), 'utf8')).toContain(
      'NOTE: log fetched'
    )
  })

  it('renews a client token mid-job and uses it for subsequent compute calls', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    expireDuringPoll = () => clock.mockReturnValue(5000000)
    auth = await getAuthConfig(target)
    jest.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const result = await executeJobViya(
      getSASjs(target),
      auth,
      '/app/job',
      target,
      true,
      false,
      path.join(dir, 'job.log'),
      undefined,
      false,
      undefined,
      false
    )
    expect(result).toBe(true)
    expect(
      requests.find((r) => r.url.startsWith('/compute-log?'))?.authorization
    ).toBe(`Bearer client-token-${tokens}`)
    expect(fs.readFileSync(path.join(dir, 'job.log'), 'utf8')).toContain(
      'NOTE: log fetched'
    )
    expect(
      requests.find((r) => r.url === '/compute/sessions/s/jobs/j')
        ?.authorization
    ).toBe(renewedComputeBearer())
  })
})
