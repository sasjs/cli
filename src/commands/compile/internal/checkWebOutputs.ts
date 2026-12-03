import path from 'path'
import { stat } from 'fs/promises'
import {
  folderExists,
  getAbsolutePath,
  listFilesInFolder,
  listSubFoldersInFolder,
  ServerType,
  Target
} from '@sasjs/utils'
import { getStreamConfig } from '../../../utils/config'
import { getAssetServiceFileName } from '../../web/internal/sas9/generateAssetService'
import {
  getWebAssetPaths,
  isWebAssetFile
} from '../../web/internal/webAssetPaths'

const hasType = async (filePath: string, type: 'file' | 'directory') => {
  try {
    const info = await stat(filePath)
    return type === 'file' ? info.isFile() : info.isDirectory()
  } catch (_) {
    return false
  }
}

const isFile = (filePath: string) => hasType(filePath, 'file')
const isDirectory = (folderPath: string) => hasType(folderPath, 'directory')

/** Return a reason to compile if a streamed output or its configuration is missing. */
export const checkWebOutputs = async (
  target: Target
): Promise<string | undefined> => {
  const config = await getStreamConfig(target)
  if (!config.streamWeb) return undefined

  const { buildDestinationFolder } = process.sasjsConstants
  // Invalid configuration must reach web compilation instead of being skipped.
  if (!config.webSourcePath || !config.streamWebFolder)
    return 'Invalid stream configuration: webSourcePath and streamWebFolder are required.'

  const destination = path.join(buildDestinationFolder, config.streamWebFolder)
  const extension = target.serverType === ServerType.Sas9 ? 'sas' : 'html'
  const entry = path.join(
    buildDestinationFolder,
    `${config.streamServiceName}.${extension}`
  )
  if (!(await isFile(entry))) return `Missing streamed web output: ${entry}`
  if (!(await isDirectory(destination)))
    return `Missing streamed web output directory: ${destination}`

  const source = getAbsolutePath(config.webSourcePath, process.projectDir)
  if (
    !(await isDirectory(source)) ||
    !(await isFile(path.join(source, 'index.html')))
  )
    return `Missing web source or index.html: ${source}`
  if (
    target.serverType !== ServerType.Sas9 &&
    !(await isFile(path.join(destination, 'index.html')))
  )
    return `Missing streamed web output: ${path.join(destination, 'index.html')}`

  const checkFolder = async (
    from: string,
    to: string
  ): Promise<string | undefined> => {
    if (!(await isDirectory(to))) return to
    for (const name of await listFilesInFolder(from)) {
      if (!isWebAssetFile(name)) continue
      const outputName =
        target.serverType === ServerType.Sas9
          ? getAssetServiceFileName(name)
          : name
      const output = path.join(to, outputName)
      if (!(await isFile(output))) return output
    }
    for (const subfolder of await listSubFoldersInFolder(from)) {
      const missing = await checkFolder(
        path.join(from, subfolder),
        path.join(to, subfolder)
      )
      if (missing) return missing
    }
    return undefined
  }

  for (const fullPath of getWebAssetPaths(config)) {
    if (await folderExists(fullPath)) {
      if (!(await isDirectory(fullPath)))
        return `Web asset source is not a directory: ${fullPath}`
      // A failed scan must trigger compilation rather than abort the status check.
      try {
        const missing = await checkFolder(fullPath, destination)
        if (missing) return `Missing streamed web output: ${missing}`
      } catch (_) {
        return `Cannot scan web asset source: ${fullPath}`
      }
    }
  }
  return undefined
}
