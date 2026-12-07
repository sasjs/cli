import http from 'http'
import { AddressInfo } from 'net'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

// Exercise the factories used by the live fixtures without running deployment or
// unsafe live cleanup hooks. The child is killed on timeout even if adapter
// session-management timers remain active after a failed context lookup.
it.each(['job', 'flow'])(
  '%s fixture creates its adapter session in the target context',
  async (fixture) => {
    const sessionContexts: string[] = []
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/compute/contexts?limit=10000')
        return res.end(
          JSON.stringify({
            items: [
              { id: 'target', name: 'sasjs cli compute context' },
              { id: 'default', name: 'SAS Job Execution compute context' }
            ]
          })
        )
      if (
        req.method === 'POST' &&
        /^\/compute\/contexts\/[^/]+\/sessions$/.test(req.url || '')
      ) {
        const id = req.url!.split('/')[3]
        sessionContexts.push(id)
        return res.end(
          JSON.stringify({
            id: 's1',
            state: 'idle',
            creationTimeStamp: new Date().toISOString(),
            attributes: { sessionInactiveTimeout: 3600 },
            links: [{ rel: 'state', href: '/sessionstate' }]
          })
        )
      }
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
        return res.end(JSON.stringify({ items: [{ line: 'NOTE: done' }] }))
      res.statusCode = 500
      res.end(
        JSON.stringify({ message: `Unexpected ${req.method} ${req.url}` })
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      await execFileAsync(
        process.execPath,
        [
          path.join(__dirname, 'fixtureAdapterContextProbe.cjs'),
          fixture,
          serverUrl
        ],
        { timeout: 5000 }
      )
      expect(sessionContexts.length).toBeGreaterThan(0)
      expect([...new Set(sessionContexts)]).toEqual(['target'])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  },
  10000
)
