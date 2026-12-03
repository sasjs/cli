import { StreamConfig, getAbsolutePath } from '@sasjs/utils'

/** Resolve the directories consumed by the streamed asset generator. */
export const getWebAssetPaths = ({
  webSourcePath,
  assetPaths
}: StreamConfig): string[] => {
  const source = getAbsolutePath(webSourcePath, process.projectDir)
  return [
    source,
    ...(assetPaths ?? []).map((assetPath) => getAbsolutePath(assetPath, source))
  ]
}

/** Assets require a nonempty name and extension. */
export const isWebAssetFile = (name: string): boolean => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1
}
