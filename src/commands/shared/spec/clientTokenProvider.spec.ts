import {
  clientTokenProvider,
  enableClientTokenProvider,
  freshJobLogToken
} from '../clientTokenProvider'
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

it('coalesces concurrent renewals and retries after a failed token request', async () => {
  let rejectFirst!: (error: Error) => void
  const mint = jest
    .spyOn(auth, 'getClientCredentialsToken')
    .mockImplementationOnce(
      () => new Promise((_, reject) => (rejectFirst = reject))
    )
    .mockResolvedValueOnce({
      access_token: 'renewed',
      accessTokenExpiresAt: Date.now() + 60000
    })
  const provider = clientTokenProvider(
    {} as any,
    {
      client: 'client',
      secret: 'secret',
      access_token: ''
    } as any
  )
  const first = provider()
  const second = provider()
  expect(mint).toHaveBeenCalledTimes(1)
  rejectFirst(new Error('temporary failure'))
  await expect(first).rejects.toThrow('temporary failure')
  await expect(second).rejects.toThrow('temporary failure')
  await expect(provider()).resolves.toBe('renewed')
  await expect(provider()).resolves.toBe('renewed')
  expect(mint).toHaveBeenCalledTimes(2)
})

it('does not replace the adapter client for user credentials', async () => {
  const adapter = { sasViyaApiClient: {} }
  const userAuth = { grantType: 'password', access_token: 'user-token' } as any
  enableClientTokenProvider(adapter as any, {} as any, userAuth)
  expect(adapter.sasViyaApiClient).toEqual({})
  await expect(freshJobLogToken({} as any, userAuth)).resolves.toBe(
    'user-token'
  )
})

it('rejects an adapter without client-token-provider support', () => {
  expect(() =>
    enableClientTokenProvider(
      {} as any,
      {} as any,
      {
        grantType: 'client_credentials'
      } as any
    )
  ).toThrow('Client credentials require a compatible @sasjs/adapter')
})
