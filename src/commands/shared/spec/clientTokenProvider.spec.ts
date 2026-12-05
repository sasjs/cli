import { clientTokenProvider } from '../clientTokenProvider'
import * as auth from '../../../utils/auth'

it('renews an expired client bearer before the next request', async () => {
  const now = Date.now()
  jest.spyOn(Date, 'now').mockReturnValue(now)
  const mint = jest.spyOn(auth, 'getClientCredentialsToken').mockResolvedValue({
    access_token: 'renewed',
    accessTokenExpiresAt: now + 20000
  })
  const provider = clientTokenProvider(
    {} as any,
    {
      grantType: 'client_credentials',
      client: 'client',
      secret: 'secret',
      access_token: 'initial',
      accessTokenExpiresAt: now + 10000
    } as any
  )
  expect(await provider()).toBe('initial')
  jest.spyOn(Date, 'now').mockReturnValue(now + 11000)
  expect(await provider()).toBe('renewed')
  expect(mint).toHaveBeenCalledTimes(1)
})
