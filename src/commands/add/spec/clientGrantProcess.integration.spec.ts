import http from 'http'
import { AddressInfo } from 'net'
import { spawn } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'

it('runs add cred noninteractively and persists the selected client grant', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-cli-grant-'))
  const seen: Array<{ url?: string; body: string; authorization?: string }> = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      seen.push({
        url: req.url,
        body,
        authorization: req.headers.authorization
      })
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({ access_token: 'fixture-token', expires_in: 3600 })
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  mkdirSync(path.join(dir, 'sasjs'))
  writeFileSync(
    path.join(dir, 'sasjs', 'sasjsconfig.json'),
    JSON.stringify({
      targets: [
        {
          name: 'demo',
          serverType: 'SASVIYA',
          serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          appLoc: '/Public/test'
        }
      ]
    })
  )
  try {
    const result = await new Promise<{ code: number | null; output: string }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            path.resolve(__dirname, '../../../../build/index.js'),
            'add',
            'cred',
            '-t',
            'demo',
            '--grant-type',
            'client_credentials'
          ],
          {
            cwd: dir,
            env: {
              PATH: process.env.PATH,
              HOME: dir,
              USERPROFILE: dir,
              TMPDIR: process.env.TMPDIR,
              CLIENT: 'fixture-client',
              SECRET: 'fixture-secret'
            }
          }
        )
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, output }))
      }
    )
    expect(result).toEqual(expect.objectContaining({ code: 0 }))
    expect(seen).toEqual([
      {
        url: '/SASLogon/oauth/token',
        body: 'grant_type=client_credentials',
        authorization: `Basic ${Buffer.from('fixture-client:fixture-secret').toString('base64')}`
      }
    ])
    expect(readFileSync(path.join(dir, '.env.demo'), 'utf8')).toContain(
      'GRANT_TYPE=client_credentials'
    )
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})
