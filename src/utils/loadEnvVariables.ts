import path from 'path'
import dotenv from 'dotenv'
import { fileExists } from '@sasjs/utils/file'

let credentialSources:
  { shell: NodeJS.ProcessEnv; project?: Record<string, string> } | undefined

export function getInputCredentialSources() {
  return credentialSources || { shell: process.env }
}

export async function loadProjectEnvVariables() {
  credentialSources = {
    shell: { CLIENT: process.env.CLIENT, SECRET: process.env.SECRET }
  }
  await loadEnvVariables('.env')
}

export async function loadTargetEnvVariables(targetName: string) {
  await loadEnvVariables(`.env.${targetName}`)
}

async function loadEnvVariables(fileName: string) {
  const envFileExistsInCurrentPath = await fileExists(
    path.join(process.cwd(), fileName)
  )
  const envFileExistsInParentPath = await fileExists(
    path.join(process.cwd(), '..', fileName)
  )
  const envFilePath = envFileExistsInCurrentPath
    ? path.join(process.cwd(), fileName)
    : envFileExistsInParentPath
      ? path.join(process.cwd(), '..', fileName)
      : null
  if (envFilePath) {
    const result = dotenv.config({ path: envFilePath })
    if (fileName === '.env' && credentialSources)
      credentialSources.project = result.parsed
  }
}
