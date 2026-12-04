import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { getCredentialsInputForViya } from '../internal/input'
import * as input from '@sasjs/utils/input'

it.each([
  ['changed', 'new-client', '', 'new-secret'],
  ['unchanged', 'old-client', 'old-secret', 'old-secret']
])(
  'uses the right secret default when the client is %s',
  async (_, client, secretDefault, secret) => {
    const oldClient = process.env.CLIENT
    const oldDir = process.projectDir
    process.projectDir = os.tmpdir()
    const oldSecret = process.env.SECRET
    process.env.CLIENT = 'old-client'
    process.env.SECRET = 'old-secret'
    const getString = jest
      .spyOn(input, 'getString')
      .mockResolvedValueOnce(client)
      .mockResolvedValueOnce(secret)
    try {
      expect(await getCredentialsInputForViya('demo')).toEqual({
        client,
        secret
      })
      expect(getString).toHaveBeenNthCalledWith(
        2,
        'Please enter your Client Secret: ',
        expect.any(Function),
        secretDefault
      )
    } finally {
      getString.mockRestore()
      process.projectDir = oldDir
      if (oldClient === undefined) delete process.env.CLIENT
      else process.env.CLIENT = oldClient
      if (oldSecret === undefined) delete process.env.SECRET
      else process.env.SECRET = oldSecret
    }
  }
)

it('rejects an incomplete shell pair instead of borrowing the target file secret', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-pair-'))
  const oldDir = process.projectDir
  const oldClient = process.env.CLIENT
  const oldSecret = process.env.SECRET
  const oldTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    value: false,
    configurable: true
  })
  process.projectDir = dir
  process.env.CLIENT = 'shell-client'
  delete process.env.SECRET
  writeFileSync(
    path.join(dir, '.env.demo'),
    'CLIENT=file-client\nSECRET=file-secret\n'
  )
  try {
    await expect(getCredentialsInputForViya('demo', true)).rejects.toThrow(
      'Set CLIENT and SECRET for non-interactive client credentials.'
    )
  } finally {
    if (oldTty) Object.defineProperty(process.stdin, 'isTTY', oldTty)
    else delete (process.stdin as { isTTY?: boolean }).isTTY
    process.projectDir = oldDir
    if (oldClient === undefined) delete process.env.CLIENT
    else process.env.CLIENT = oldClient
    if (oldSecret === undefined) delete process.env.SECRET
    else process.env.SECRET = oldSecret
    rmSync(dir, { recursive: true, force: true })
  }
})
