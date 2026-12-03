import * as http from 'http'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { ServerType, Target } from '@sasjs/utils'
import { setConstants } from '../../../utils/setConstants'
import { deployToSasViyaWithServicePack } from '../deployToSasViyaWithServicePack'

describe('service pack deploy with loopback OAuth and Viya APIs', () => {
  it('refreshes and persists a rotated user token during deployment without changing identity', async () => {
    const realDate = Date
    let now = realDate.now()
    class ClockDate extends realDate {
      constructor(value?: any) {
        super(value === undefined ? now : value)
      }
      static now() {
        return now
      }
    }
    const jwt = (exp: number) =>
      `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.sig`
    const initial = jwt(Math.floor(now / 1000) + 360)
    const renewed = jwt(Math.floor(now / 1000) + 7200)
    const requests: { url: string; auth?: string; body: string }[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        const url = req.url!
        requests.push({ url, auth: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        if (url === '/SASLogon/oauth/token') {
          if (
            !body.includes('refresh_token') ||
            !body.includes('original-refresh')
          ) {
            res.statusCode = 400
            res.end('{}')
          } else
            res.end(
              JSON.stringify({
                access_token: renewed,
                refresh_token: 'rotated-refresh'
              })
            )
        } else if (url.startsWith('/folders/folders/@item'))
          res.end(JSON.stringify({ id: 'parent', memberCount: 0 }))
        else if (url.startsWith('/folders/folders?'))
          res.end(JSON.stringify({ id: 'created', links: [] }))
        else if (url.startsWith('/types/types')) {
          now += 400000
          res.end(JSON.stringify({ items: [] }))
        } else if (url.startsWith('/files/files?'))
          res.end(JSON.stringify({ id: 'file', links: [] }))
        else {
          res.statusCode = 404
          res.end('{}')
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'servicepack-user-'))
    const saved = {
      project: process.projectDir,
      current: process.currentDir,
      constants: process.sasjsConstants,
      logger: process.logger
    }
    const oldEnv = { ...process.env }
    try {
      for (const key of [
        'CLIENT',
        'SECRET',
        'ACCESS_TOKEN',
        'REFRESH_TOKEN',
        'GRANT_TYPE'
      ])
        delete process.env[key]
      process.projectDir = process.currentDir = dir
      process.logger = {
        info() {},
        warn() {},
        error() {},
        success() {},
        log() {}
      } as any
      const target = new Target({
        name: 'user',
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
        path.join(dir, '.env.user'),
        `ACCESS_TOKEN=${initial}\nREFRESH_TOKEN=original-refresh\n`
      )
      const pack = path.join(dir, 'pack.json')
      fs.writeFileSync(
        pack,
        JSON.stringify({
          members: [
            {
              name: 'services',
              type: 'folder',
              members: [
                {
                  name: 'one.txt',
                  type: 'file',
                  code: Buffer.from('one').toString('base64')
                },
                {
                  name: 'two.txt',
                  type: 'file',
                  code: Buffer.from('two').toString('base64')
                }
              ]
            }
          ]
        })
      )
      await setConstants()
      global.Date = ClockDate as DateConstructor
      await deployToSasViyaWithServicePack(pack, target, true)
      const oauth = requests.filter((r) => r.url === '/SASLogon/oauth/token')
      expect(oauth).toHaveLength(1)
      expect(oauth[0].auth).toBe(
        `Basic ${Buffer.from('sas.cli:').toString('base64')}`
      )
      expect(requests.find((r) => r.url.startsWith('/types/types'))?.auth).toBe(
        `Bearer ${initial}`
      )
      expect(
        requests
          .filter((r) => r.url.startsWith('/files/files?'))
          .map((r) => r.auth)
      ).toEqual([`Bearer ${renewed}`, `Bearer ${renewed}`])
      const persisted = fs.readFileSync(path.join(dir, '.env.user'), 'utf8')
      expect(persisted).toContain(`ACCESS_TOKEN=${renewed}`)
      expect(persisted).toContain('REFRESH_TOKEN=rotated-refresh')
    } finally {
      global.Date = realDate
      process.env = oldEnv
      process.projectDir = saved.project
      process.currentDir = saved.current
      process.sasjsConstants = saved.constants
      process.logger = saved.logger
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuses the client token until it expires mid-deploy, then renews it', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    const requests: { url: string; auth?: string; body: string }[] = []
    let tokens = 0
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        const url = req.url!
        requests.push({ url, auth: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        if (url === '/SASLogon/oauth/token') {
          tokens++
          res.end(
            JSON.stringify({ access_token: `token-${tokens}`, expires_in: 20 })
          )
        } else if (url.startsWith('/folders/folders/@item')) {
          res.end(JSON.stringify({ id: 'parent', memberCount: 0 }))
        } else if (url.startsWith('/folders/folders?')) {
          res.end(JSON.stringify({ id: 'created', links: [] }))
        } else if (url.startsWith('/types/types')) {
          clock.mockReturnValue(1025000)
          res.end(JSON.stringify({ items: [] }))
        } else if (url.startsWith('/files/files?')) {
          res.end(JSON.stringify({ id: 'file', links: [] }))
        } else {
          res.statusCode = 404
          res.end(JSON.stringify({ error: `unexpected ${url}` }))
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'servicepack-integration-')
    )
    const saved = {
      project: process.projectDir,
      current: process.currentDir,
      constants: process.sasjsConstants,
      logger: process.logger
    }
    const oldEnv = { ...process.env }
    try {
      for (const key of [
        'CLIENT',
        'SECRET',
        'ACCESS_TOKEN',
        'REFRESH_TOKEN',
        'GRANT_TYPE'
      ])
        delete process.env[key]
      process.projectDir = process.currentDir = dir
      process.logger = {
        info() {},
        warn() {},
        error() {},
        success() {},
        log() {}
      } as any
      const target = new Target({
        name: 'deploy',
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
        path.join(dir, '.env.deploy'),
        'CLIENT=client\nSECRET=secret\nGRANT_TYPE=client_credentials\n'
      )
      const pack = path.join(dir, 'pack.json')
      fs.writeFileSync(
        pack,
        JSON.stringify({
          members: [
            {
              name: 'services',
              type: 'folder',
              members: [
                {
                  name: 'one.txt',
                  type: 'file',
                  code: Buffer.from('one').toString('base64')
                },
                {
                  name: 'two.txt',
                  type: 'file',
                  code: Buffer.from('two').toString('base64')
                }
              ]
            }
          ]
        })
      )
      await setConstants()
      await deployToSasViyaWithServicePack(pack, target, true)
      const operations = requests.filter(
        (r) => r.url !== '/SASLogon/oauth/token'
      )
      expect(tokens).toBe(2)
      expect(
        requests
          .filter((r) => r.url === '/SASLogon/oauth/token')
          .map((r) => r.body)
      ).toEqual([
        'grant_type=client_credentials',
        'grant_type=client_credentials'
      ])
      expect(
        operations
          .filter((r) => r.url.startsWith('/folders/'))
          .map((r) => r.auth)
      ).toEqual(['Bearer token-1', 'Bearer token-1'])
      expect(
        operations.find((r) => r.url.startsWith('/types/types'))?.auth
      ).toBe('Bearer token-1')
      expect(
        operations
          .filter((r) => r.url.startsWith('/files/files?'))
          .map((r) => r.auth)
      ).toEqual(['Bearer token-2', 'Bearer token-2'])
    } finally {
      process.env = oldEnv
      process.projectDir = saved.project
      process.currentDir = saved.current
      process.sasjsConstants = saved.constants
      process.logger = saved.logger
      clock.mockRestore()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
