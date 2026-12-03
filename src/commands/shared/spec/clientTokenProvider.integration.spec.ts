import * as http from 'http'
import { ServerType, Target } from '@sasjs/utils'
import { getSASjs } from '../../../utils/config'
import { enableClientTokenProvider } from '../clientTokenProvider'

describe('real adapter context token provider', () => {
  it('renews between context HTTP operations after a short expiry', async () => {
    const headers: (string | undefined)[] = []
    let minted = 0
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/SASLogon/oauth/token') {
        minted++
        res.end(
          JSON.stringify({ access_token: `new-${minted}`, expires_in: 30 })
        )
      } else {
        headers.push(req.headers.authorization)
        res.end(JSON.stringify({ items: [] }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const clock = jest.spyOn(Date, 'now').mockReturnValue(10000)
    try {
      const target = new Target({
        name: 'ctx',
        appLoc: '/',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`
      })
      const sasjs = getSASjs(target)
      enableClientTokenProvider(sasjs, target, {
        client: 'client',
        secret: 'secret',
        access_token: 'initial',
        grantType: 'client_credentials',
        accessTokenExpiresAt: 11000
      } as any)
      await sasjs.getComputeContexts('initial')
      clock.mockReturnValue(50000)
      await sasjs.getComputeContexts('initial')
      expect(headers).toEqual(['Bearer new-1', 'Bearer new-2'])
      expect(minted).toBe(2)
    } finally {
      clock.mockRestore()
      server.close()
    }
  })
})
