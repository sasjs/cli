import http from 'http'
import { AddressInfo } from 'net'
import os from 'os'
import SASjs from '@sasjs/adapter/node'
import { ServerType, Target } from '@sasjs/utils'
import { getAuthConfig } from '../../../utils/config'
import { enableClientTokenProvider } from '../clientTokenProvider'

it('uses renewed bearer tokens on real adapter folder requests', async () => {
  let minted = 0
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/SASLogon/oauth/token') {
      minted++
      res.end(
        JSON.stringify({ access_token: `token-${minted}`, expires_in: 1 })
      )
    } else {
      seen.push(req.headers.authorization || '')
      res.end(JSON.stringify({ items: [] }))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const target = new Target({
    name: 'app',
    serverType: ServerType.SasViya,
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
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
      serverUrl: target.serverUrl,
      serverType: ServerType.SasViya,
      appLoc: target.appLoc
    })
    enableClientTokenProvider(sasjs, target, auth)
    const api = (sasjs as any).sasViyaApiClient
    await api.getComputeContexts(auth.access_token)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await api.getComputeContexts(auth.access_token)
    expect(minted).toBe(2)
    expect(seen).toEqual(['Bearer token-1', 'Bearer token-2'])
  } finally {
    process.projectDir = originalProjectDir
    delete process.env.GRANT_TYPE
    delete process.env.CLIENT
    delete process.env.SECRET
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
