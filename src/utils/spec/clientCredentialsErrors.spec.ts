import * as http from 'http'
import { ServerType, Target } from '@sasjs/utils'
import { getClientCredentialsToken } from '../auth'

describe('client credentials diagnostics', () => {
  it('reports rejected credentials without exposing server response or secrets', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 401
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          error: 'invalid_client',
          error_description: 'sensitive-test-secret'
        })
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'test',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/'
      })
      let message = ''
      try {
        await getClientCredentialsToken(
          target,
          'test-client',
          'sensitive-test-secret'
        )
      } catch (error: any) {
        message = error.message
      }
      expect(message).toMatch(/invalid client credentials/i)
      expect(message).not.toContain('sensitive-test-secret')
    } finally {
      server.close()
    }
  })
})
