import dotenv from 'dotenv'

/** Encode one value without allowing additional dotenv assignments. */
export function dotenvValue(value: string): string {
  if (/[\r\n\0]/.test(value))
    throw new Error('Unsupported character in dotenv credential.')
  for (const encoded of [value, `'${value}'`, `"${value}"`, `\`${value}\``]) {
    if (dotenv.parse(`VALUE=${encoded}\n`).VALUE === value) return encoded
  }
  throw new Error('Unsupported character in dotenv credential.')
}
