import http from 'http'
import { AddressInfo } from 'net'
import os from 'os'
import { ServerType, Target } from '@sasjs/utils'
import { getAuthConfig } from '../config'

it('mints a Viya client token without using a user refresh token', async () => {
  const requests: Array<{ auth?: string; body: string }> = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      requests.push({ auth: req.headers.authorization, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({ access_token: 'service-token', expires_in: 3600 })
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const originalProjectDir = process.projectDir
  process.projectDir = os.tmpdir()
  process.env.GRANT_TYPE = 'client_credentials'
  process.env.CLIENT = 'example-client'
  process.env.SECRET = 'example-secret'
  try {
    const target = new Target({
      name: 'service',
      serverType: ServerType.SasViya,
      serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      appLoc: '/Public/test'
    })
    const auth = await getAuthConfig(target)
    expect(auth).toEqual(
      expect.objectContaining({
        grantType: 'client_credentials',
        client: 'example-client',
        secret: 'example-secret',
        access_token: 'service-token'
      })
    )
    expect(requests).toEqual([
      {
        auth: `Basic ${Buffer.from('example-client:example-secret').toString('base64')}`,
        body: 'grant_type=client_credentials'
      }
    ])
  } finally {
    process.projectDir = originalProjectDir
    delete process.env.GRANT_TYPE
    delete process.env.CLIENT
    delete process.env.SECRET
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
