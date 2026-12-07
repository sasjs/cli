class ProcessExit {
  constructor(readonly code: string | number | null | undefined) {}
}

/** Intercept a single invocation without letting an exit fall through to later code. */
export async function runWithExpectedExit<T>(
  operation: () => Promise<T>,
  expectedCode?: number
): Promise<T | undefined> {
  const exit = jest.spyOn(process, 'exit').mockImplementation((code) => {
    throw new ProcessExit(code)
  })
  try {
    let result: T
    try {
      result = await operation()
    } catch (error) {
      if (!(error instanceof ProcessExit)) throw error
      expect(expectedCode).toBeDefined()
      expect(error.code).toBe(expectedCode)
      return undefined
    }
    expect(expectedCode).toBeUndefined()
    return result
  } finally {
    exit.mockRestore()
  }
}
