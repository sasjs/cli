import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as http from 'http'
import { ServerType, Target } from '@sasjs/utils'
import { runSasJob } from '../request'
import { setConstants } from '../../../utils/setConstants'
import { runTest } from '../../testing/test'
import * as config from '../../../utils/config'

const expiredToken = () =>
  `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.sig`

describe('request with the real adapter', () => {
  it('persists a rotated user token during a CLI test execution', async () => {
    const seen: { url: string; authorization?: string }[] = []
    const server = http.createServer()
    const auth: any = {
      client: 'client',
      secret: 'secret',
      access_token: 'opaque-fresh',
      refresh_token: 'old-refresh'
    }
    // Force the next getTokens call to occur after the first state response.
    // Complete on the second state poll.
    server.on('request', (req, res) => {
      seen.push({ url: req.url!, authorization: req.headers.authorization })
      req.resume()
      const url = req.url!
      res.setHeader('content-type', 'application/json')
      if (url.startsWith('/folders/folders/@item'))
        res.end(JSON.stringify({ id: 'folder', memberCount: 1 }))
      else if (url.startsWith('/folders/folders/folder/members'))
        res.end(
          JSON.stringify({
            items: [
              {
                name: 'first',
                links: [{ rel: 'getResource', href: '/definition' }]
              }
            ]
          })
        )
      else if (url === '/definition') res.end('{}')
      else if (url.startsWith('/jobExecution/jobs?_action=wait'))
        res.end(
          JSON.stringify({
            id: 'j',
            links: [
              { rel: 'state', href: '/state' },
              { rel: 'self', href: '/jobExecution/jobs/j' }
            ]
          })
        )
      else if (url.startsWith('/state')) {
        const count = seen.filter((entry) =>
          entry.url.startsWith('/state')
        ).length
        if (count === 1) auth.access_token = expiredToken()
        res.setHeader('content-type', 'text/plain')
        res.end(count === 1 ? 'running' : 'completed')
      } else if (url === '/SASLogon/oauth/token')
        res.end(
          JSON.stringify({
            access_token: 'new-user-token',
            refresh_token: 'rotated-refresh'
          })
        )
      else if (url === '/jobExecution/jobs/j')
        res.end(
          JSON.stringify({ results: { '_webout.json': '/output' }, links: [] })
        )
      else if (url === '/output/content')
        res.end(
          JSON.stringify({
            test_results: [{ TEST_RESULT: 'PASS', TEST_DESCRIPTION: 'ok' }]
          })
        )
      else {
        res.statusCode = 404
        res.end('{}')
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-adapter-test-'))
    const old = {
      project: process.projectDir,
      current: process.currentDir,
      constants: process.sasjsConstants,
      logger: process.logger
    }
    try {
      process.projectDir = process.currentDir = dir
      process.logger = {
        info: () => {},
        warn: () => {},
        error: () => {},
        success: () => {},
        log: () => {},
        table: () => {}
      } as any
      const target = new Target({
        name: 'integration',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/app'
      })
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target.toJson()] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.integration'),
        'CLIENT=client\nSECRET=secret\nACCESS_TOKEN=opaque-fresh\nREFRESH_TOKEN=old-refresh\n'
      )
      fs.writeFileSync(
        path.join(dir, 'flow.json'),
        JSON.stringify({ tests: ['first.sas'] })
      )
      await setConstants()
      // Capture the actual resolver's object so the test can simulate expiry while polling.
      const original = config.getAuthConfig
      jest
        .spyOn(config, 'getAuthConfig')
        .mockImplementation(async (t: Target) => {
          Object.assign(auth, await original(t))
          return auth
        })
      await runTest(target, [], 'results', 'flow.json')
      expect(seen.some((entry) => entry.url === '/SASLogon/oauth/token')).toBe(
        true
      )
      expect(
        fs.readFileSync(path.join(dir, '.env.integration'), 'utf8')
      ).toContain('REFRESH_TOKEN=rotated-refresh')
    } finally {
      process.projectDir = old.project
      process.currentDir = old.current
      process.sasjsConstants = old.constants
      process.logger = old.logger
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('persists a user token rotated during the initial JES poll', async () => {
    const seen: string[] = []
    const server = http.createServer((req, res) => {
      seen.push(req.url!)
      req.resume()
      const url = req.url!
      res.setHeader('content-type', 'application/json')
      if (url.startsWith('/folders/folders/@item'))
        res.end(JSON.stringify({ id: 'folder', memberCount: 1 }))
      else if (url.startsWith('/folders/folders/folder/members'))
        res.end(
          JSON.stringify({
            items: [
              {
                name: 'first',
                links: [{ rel: 'getResource', href: '/definition' }]
              }
            ]
          })
        )
      else if (url === '/definition') res.end('{}')
      else if (url.startsWith('/jobExecution/jobs?_action=wait')) {
        auth.access_token = expiredToken()
        res.end(
          JSON.stringify({
            id: 'j',
            links: [
              { rel: 'state', href: '/state' },
              { rel: 'self', href: '/jobExecution/jobs/j' }
            ]
          })
        )
      } else if (url.startsWith('/state')) {
        res.setHeader('content-type', 'text/plain')
        res.end('completed')
      } else if (url === '/SASLogon/oauth/token')
        res.end(
          JSON.stringify({
            access_token: 'new-user-token',
            refresh_token: 'rotated-refresh'
          })
        )
      else if (url === '/jobExecution/jobs/j')
        res.end(
          JSON.stringify({ results: { '_webout.json': '/output' }, links: [] })
        )
      else if (url === '/output/content')
        res.end(
          JSON.stringify({
            test_results: [{ TEST_RESULT: 'PASS', TEST_DESCRIPTION: 'ok' }]
          })
        )
      else {
        res.statusCode = 404
        res.end('{}')
      }
    })
    const auth: any = {
      client: 'client',
      secret: 'secret',
      access_token: 'opaque-fresh',
      refresh_token: 'old-refresh'
    }
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-initial-poll-'))
    const old = {
      project: process.projectDir,
      current: process.currentDir,
      constants: process.sasjsConstants,
      logger: process.logger
    }
    try {
      process.projectDir = process.currentDir = dir
      process.logger = {
        info() {},
        warn() {},
        error() {},
        success() {},
        log() {},
        table() {}
      } as any
      const target = new Target({
        name: 'integration',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/app'
      })
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target.toJson()] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.integration'),
        'CLIENT=client\nSECRET=secret\nACCESS_TOKEN=opaque-fresh\nREFRESH_TOKEN=old-refresh\n'
      )
      fs.writeFileSync(
        path.join(dir, 'flow.json'),
        JSON.stringify({ tests: ['first.sas'] })
      )
      await setConstants()
      const original = config.getAuthConfig
      jest
        .spyOn(config, 'getAuthConfig')
        .mockImplementation(async (t: Target) => {
          Object.assign(auth, await original(t))
          return auth
        })
      await runTest(target, [], 'results', 'flow.json')
      expect(seen).toContain('/SASLogon/oauth/token')
      expect(
        fs.readFileSync(path.join(dir, '.env.integration'), 'utf8')
      ).toContain('REFRESH_TOKEN=rotated-refresh')
    } finally {
      process.projectDir = old.project
      process.currentDir = old.current
      process.sasjsConstants = old.constants
      process.logger = old.logger
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists an adapter-rotated user token before the next CLI invocation', async () => {
    const requests: { url: string; authorization?: string }[] = []
    const server = http.createServer((req, res) => {
      requests.push({ url: req.url!, authorization: req.headers.authorization })
      req.resume()
      res.setHeader('content-type', 'application/json')
      if (req.url!.startsWith('/SASLogon/oauth/token')) {
        res.end(
          JSON.stringify({
            access_token: 'new-user-token',
            refresh_token: 'rotated-refresh'
          })
        )
      } else if (req.url!.startsWith('/folders/folders/@item')) {
        res.end(JSON.stringify({ id: 'folder', memberCount: 0 }))
      } else if (req.url!.startsWith('/folders/folders/folder/members')) {
        res.end(JSON.stringify({ items: [] }))
      } else if (req.url!.startsWith('/SASJobExecution/')) {
        res.end(JSON.stringify({ result: 'ok' }))
      } else {
        res.statusCode = 404
        res.end('{}')
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-adapter-'))
    const oldProject = process.projectDir
    const oldCurrent = process.currentDir
    const oldConstants = process.sasjsConstants
    const oldLogger = process.logger
    try {
      process.projectDir = process.currentDir = dir
      process.logger = {
        info: () => {},
        warn: () => {},
        error: () => {},
        success: () => {},
        log: () => {}
      } as any
      const serverUrl = `http://127.0.0.1:${(server.address() as any).port}`
      const target = new Target({
        name: 'integration',
        serverType: ServerType.SasViya,
        serverUrl,
        appLoc: '/app'
      })
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target.toJson()] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.integration'),
        `CLIENT=client\nSECRET=secret\nACCESS_TOKEN=${expiredToken()}\nREFRESH_TOKEN=old-refresh\n`
      )
      fs.writeFileSync(
        path.join(dir, 'request.json'),
        JSON.stringify({ useComputeApi: null, debug: false })
      )
      await setConstants()
      const auth = {
        client: 'client',
        secret: 'secret',
        access_token: expiredToken(),
        refresh_token: 'old-refresh'
      }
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
          'result.json'
        )
      ).toBe(true)
      expect(
        fs.readFileSync(path.join(dir, '.env.integration'), 'utf8')
      ).toContain('REFRESH_TOKEN=rotated-refresh')
      expect(
        requests
          .filter((r) => r.url.startsWith('/folders/'))
          .map((r) => r.authorization)
      ).toEqual(['Bearer new-user-token', 'Bearer new-user-token'])
      expect(
        requests.find((r) => r.url.startsWith('/SASJobExecution/'))
          ?.authorization
      ).toBe('Bearer new-user-token')
    } finally {
      process.projectDir = oldProject
      process.currentDir = oldCurrent
      process.sasjsConstants = oldConstants
      process.logger = oldLogger
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
