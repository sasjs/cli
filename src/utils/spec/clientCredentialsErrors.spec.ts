import http from 'http'
import { AddressInfo } from 'net'
import { ServerType, Target } from '@sasjs/utils'
import { getClientCredentialsToken } from '../auth'

const client = 'test-client'
const secret = 'sensitive-client-secret'

it('reports a rejected client credential grant without exposing response secrets', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        error: 'invalid_client',
        error_description: `Rejected ${secret}`,
        access_token: 'sensitive-access-token'
      })
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const target = new Target({
    name: 'test',
    serverType: ServerType.SasViya,
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    appLoc: '/Public/test'
  })
  try {
    const error = await getClientCredentialsToken(target, client, secret).catch(
      (err) => err
    )
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('HTTP 401')
    expect(error.message).toContain('invalid_client')
    expect(JSON.stringify(error)).not.toContain(secret)
    expect(error.stack).not.toContain(secret)
    expect(error.stack).not.toContain('sensitive-access-token')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('reports a redirect without following it or disclosing the location', async () => {
  let redirectRequests = 0
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/redirected')) redirectRequests++
    res.writeHead(302, { Location: `/redirected?token=sensitive-access-token` })
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const target = new Target({
    name: 'test',
    serverType: ServerType.SasViya,
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    appLoc: '/Public/test'
  })
  try {
    const error = await getClientCredentialsToken(target, client, secret).catch(
      (err) => err
    )
    expect(error.message).toContain('HTTP 302')
    expect(error.message).toMatch(/redirect/i)
    expect(error.stack).not.toContain('sensitive-access-token')
    expect(error.stack).not.toContain(secret)
    expect(redirectRequests).toBe(0)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it.each(['invalid_client', 'unauthorized_client'])(
  'reports the OAuth error %s',
  async (oauthError) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: oauthError }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const target = new Target({
      name: 'test',
      serverType: ServerType.SasViya,
      serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      appLoc: '/Public/test'
    })
    try {
      await expect(
        getClientCredentialsToken(target, client, secret)
      ).rejects.toThrow(`HTTP 400, ${oauthError}`)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
)

it('does not copy arbitrary server-provided error fields into the thrown error', async () => {
  const token = 'sensitive-access-token'
  const server = http.createServer((_req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({ error: `${secret} ${token}`, error_description: secret })
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const target = new Target({
    name: 'test',
    serverType: ServerType.SasViya,
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    appLoc: '/Public/test'
  })
  try {
    const error = await getClientCredentialsToken(target, client, secret).catch(
      (err) => err
    )
    expect(error.message).toContain('HTTP 500')
    expect(error.stack).not.toContain(secret)
    expect(error.stack).not.toContain(token)
    expect(JSON.stringify(error)).not.toContain(secret)
    expect(error.cause).toBeUndefined()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
