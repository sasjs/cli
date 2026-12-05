import http from 'http'
import { AddressInfo } from 'net'
import os from 'os'
import SASjs, { SASViyaApiClient } from '@sasjs/adapter/node'
import { ServerType, Target } from '@sasjs/utils'
import { getAuthConfig } from '../../../utils/config'
import { freshJobLogToken } from '../clientTokenProvider'
import { fetchLogFileContent } from '../fetchLogFileContent'

const compatibleAdapter =
  typeof (SASViyaApiClient as any).prototype.withAccessTokenProvider ===
  'function'

;(compatibleAdapter ? it : it.skip)(
  'renews a client bearer between pages of a long job log',
  async () => {
    let minted = 0
    const bearers: string[] = []
    const server = http.createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/SASLogon/oauth/token') {
        res.end(
          JSON.stringify({ access_token: `token-${++minted}`, expires_in: 1 })
        )
        return
      }
      bearers.push(req.headers.authorization || '')
      if (bearers.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 1100))
        res.end(JSON.stringify({ items: [{ line: 'first' }] }))
      } else if (req.headers.authorization === 'Bearer token-2') {
        res.end(JSON.stringify({ items: [{ line: 'second' }] }))
      } else {
        res.statusCode = 401
        res.end(JSON.stringify({ message: 'expired' }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const target = new Target({
      name: 'app',
      serverType: ServerType.SasViya,
      serverUrl,
      appLoc: '/Public/test'
    })
    const originalProjectDir = process.projectDir
    process.projectDir = os.tmpdir()
    process.env.GRANT_TYPE = 'client_credentials'
    process.env.CLIENT = 'client'
    process.env.SECRET = 'secret'
    try {
      const auth = await getAuthConfig(target)
      const sasjs = new SASjs({
        serverUrl,
        serverType: ServerType.SasViya,
        appLoc: target.appLoc
      })
      const log = await fetchLogFileContent(
        sasjs,
        () => freshJobLogToken(target, auth),
        `${serverUrl}/log`,
        10001
      )
      expect(log.items).toEqual([{ line: 'first' }, { line: 'second' }])
      expect(bearers).toEqual(['Bearer token-1', 'Bearer token-2'])
    } finally {
      process.projectDir = originalProjectDir
      delete process.env.GRANT_TYPE
      delete process.env.CLIENT
      delete process.env.SECRET
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
)
