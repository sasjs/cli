import * as http from 'http'
import { ServerType, Target } from '@sasjs/utils'
import { discoverViyaGrants } from '../auth'

describe('Viya grant discovery', () => {
  it('does not treat an unspecified invalid_grant as proof of authorization-code support', async () => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify(
            new URLSearchParams(body).get('grant_type') === 'client_credentials'
              ? { error: 'unauthorized_client' }
              : {
                  error: 'invalid_grant',
                  error_description: 'redirect URI mismatch'
                }
          )
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'test',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/'
      })
      expect(await discoverViyaGrants(target, 'client', 'secret')).toEqual({
        client_credentials: 'unsupported',
        authorization_code: 'unknown'
      })
    } finally {
      server.close()
    }
  })
  it('recognises a specific unauthorized grant response without discarding a successful client grant', async () => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (
          new URLSearchParams(body).get('grant_type') === 'client_credentials'
        ) {
          res.end(JSON.stringify({ access_token: 'test-token' }))
        } else {
          res.statusCode = 401
          res.end(
            JSON.stringify({
              error: 'invalid_client',
              error_description: 'Unauthorized grant type'
            })
          )
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'test',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/'
      })
      expect(await discoverViyaGrants(target, 'client', 'secret')).toEqual({
        client_credentials: 'supported',
        authorization_code: 'unsupported'
      })
    } finally {
      server.close()
    }
  })
})
