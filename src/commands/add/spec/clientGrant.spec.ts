import { mkdtempSync, readFileSync, rmSync } from 'fs'
import path from 'path'
import os from 'os'
import { ServerType, Target } from '@sasjs/utils'
import { TargetScope } from '../../../types'
import { addCredential } from '../addCredential'
import * as input from '../internal/input'
import * as auth from '../../../utils/auth'
import * as save from '../internal/saveConfig'

it('sets up client credentials without asking for a user authorization code', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-'))
  process.projectDir = dir
  jest
    .spyOn(input, 'getCredentialsInputForViya')
    .mockResolvedValue({ client: 'client', secret: 'secret' })
  jest.spyOn(auth, 'getClientCredentialsToken').mockResolvedValue({
    access_token: 'access',
    accessTokenExpiresAt: Date.now() + 3600000
  })
  jest.spyOn(save, 'saveConfig').mockResolvedValue('config')
  try {
    const target = new Target({
      name: 'example',
      serverUrl: 'https://example.test',
      serverType: ServerType.SasViya,
      appLoc: '/Public/test'
    })
    await (addCredential as any)(
      target,
      false,
      TargetScope.Local,
      'client_credentials'
    )
    expect(readFileSync(path.join(dir, '.env.example'), 'utf8')).toContain(
      'GRANT_TYPE=client_credentials'
    )
    expect(auth.getClientCredentialsToken).toHaveBeenCalledWith(
      target,
      'client',
      'secret'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
