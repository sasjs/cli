import path from 'path'
import { loadDotenv } from './envProvenance'
import { fileExists } from '@sasjs/utils/file'

export async function loadProjectEnvVariables() {
  await loadEnvVariables('.env', true)
}

export async function loadTargetEnvVariables(targetName: string) {
  await loadEnvVariables(`.env.${targetName}`)
}

async function loadEnvVariables(fileName: string, project = false) {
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
    loadDotenv(envFilePath, project ? 'project' : 'target')
  }
}
