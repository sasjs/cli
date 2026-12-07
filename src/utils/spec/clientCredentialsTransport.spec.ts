import http from 'http'
import { AddressInfo } from 'net'
import { ServerType, Target } from '@sasjs/utils'
import { getClientCredentialsToken } from '../auth'

it('reports a connection refusal without exposing credentials', async () => {
  const server = http.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  const target = new Target({
    name: 'test',
    serverType: ServerType.SasViya,
    serverUrl: `http://127.0.0.1:${port}`,
    appLoc: '/Public/test'
  })
  const secret = 'sensitive-client-secret'
  const error = await getClientCredentialsToken(
    target,
    'test-client',
    secret
  ).catch((err) => err)
  expect(error).toBeInstanceOf(Error)
  expect(error.message).toContain('ECONNREFUSED')
  expect(error.stack).not.toContain(secret)
  expect(JSON.stringify(error)).not.toContain(secret)
})
