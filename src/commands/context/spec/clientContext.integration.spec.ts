import http from 'http'
import { AddressInfo } from 'net'
import SASjs, { SASViyaApiClient } from '@sasjs/adapter/node'
import { ServerType, Target } from '@sasjs/utils'
import { enableClientTokenProvider } from '../../shared/clientTokenProvider'
import { list } from '../list'

it.each([
  ['SYSUSERID=batch', 'Accessible contexts:'],
  ['ERROR: Probe failed', 'Unable to determine access:']
])(
  'reports context probe result for %s without labelling failures as inaccessible',
  async (logLine, heading) => {
    expect(typeof SASViyaApiClient.prototype.withAccessTokenProvider).toBe(
      'function'
    )
    const requests: string[] = []
    const contextBearers: string[] = []
    const server = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`)
      if (req.url === '/compute/contexts?limit=10000')
        contextBearers.push(req.headers.authorization || '')
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/SASLogon/oauth/token')
        return res.end(
          JSON.stringify({ access_token: 'renewed', expires_in: 3600 })
        )
      if (req.url === '/compute/contexts?limit=10000')
        return res.end(
          JSON.stringify({
            items: [
              { id: 'c1', name: 'Batch' },
              { id: 'c2', name: 'Other' }
            ]
          })
        )
      if (req.url === '/compute/contexts/c1/sessions')
        return res.end(
          JSON.stringify({
            id: 's1',
            state: 'idle',
            creationTimeStamp: new Date().toISOString(),
            attributes: { sessionInactiveTimeout: 3600 },
            links: [{ rel: 'state', href: '/sessionstate' }]
          })
        )
      if (req.url === '/compute/sessions/s1/jobs')
        return res.end(
          JSON.stringify({
            id: 'j1',
            links: [{ rel: 'state', href: '/jobstate' }]
          })
        )
      if (req.url?.startsWith('/jobstate')) {
        res.setHeader('Content-Type', 'text/plain')
        return res.end('completed')
      }
      if (req.url === '/compute/sessions/s1/jobs/j1')
        return res.end(
          JSON.stringify({
            id: 'j1',
            links: [{ rel: 'log', href: '/joblog' }],
            logStatistics: { lineCount: 1 }
          })
        )
      if (req.url?.startsWith('/joblog/content'))
        return res.end(JSON.stringify({ items: [{ line: logLine }] }))
      if (req.method === 'DELETE' && req.url === '/compute/sessions/s1')
        return res.end('{}')
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const target = new Target({
      name: 'app',
      serverType: ServerType.SasViya,
      serverUrl,
      appLoc: '/Public/test',
      contextName: 'Batch'
    })
    const sasjs = new SASjs({
      serverUrl,
      serverType: ServerType.SasViya,
      appLoc: target.appLoc,
      contextName: 'Batch'
    })
    const auth = {
      grantType: 'client_credentials',
      access_token: 'expired',
      accessTokenExpiresAt: 1,
      client: 'app',
      secret: 'secret',
      refresh_token: ''
    } as any
    const originalLogger = process.logger
    const messages: string[] = []
    process.logger = {
      success: (m: string) => messages.push(m),
      info: (m: string) => messages.push(m),
      error: () => {}
    } as any
    try {
      enableClientTokenProvider(sasjs, target, auth)
      await list(target, sasjs, auth)
      expect(messages.join('\n')).toContain(`${heading}\n1. Batch`)
      if (logLine === 'SYSUSERID=batch')
        expect(messages.join('\n')).toContain(
          'Unable to determine access:\n1. Other'
        )
      else
        expect(messages.join('\n')).toContain(
          'Unable to determine access:\n1. Batch\n2. Other'
        )
      expect(messages.join('\n')).not.toContain('Inaccessible contexts:')
      expect(contextBearers.length).toBeGreaterThan(0)
      expect(contextBearers).toEqual(contextBearers.map(() => 'Bearer renewed'))
      expect(requests).toContain('POST /compute/sessions/s1/jobs')
      expect(requests.some((r) => r.includes('filerefs/_webout'))).toBe(true)
    } finally {
      process.logger = originalLogger
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
)
