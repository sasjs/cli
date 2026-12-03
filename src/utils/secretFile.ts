import { constants, promises as fs } from 'fs'

/** Create private files and restrict existing files before writing secrets. */
export async function writeSecretFile(filePath: string, content: string) {
  const file = await fs.open(
    filePath,
    constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW || 0),
    0o600
  )
  try {
    await file.chmod(0o600)
    await file.truncate(0)
    await file.writeFile(content, 'utf8')
  } finally {
    await file.close()
  }
}
