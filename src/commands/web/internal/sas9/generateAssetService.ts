import path from 'path'
import { base64EncodeFile, createFile } from '@sasjs/utils'
import { getWebServiceContent } from './'

/** Return the stored process filename for a streamed SAS 9 asset. */
export const getAssetServiceFileName = (sourcePath: string): string => {
  const fileExtension = path.extname(sourcePath)
  return `${path
    .basename(sourcePath)
    .replace(
      new RegExp(fileExtension + '$'),
      fileExtension.replace('.', '-')
    )}.sas`
}

/**
 * Creates a streamed SAS 9 asset service and returns its filename.
 */
export const generateAssetService = async (
  sourcePath: string,
  destinationPath: string,
  streamWebFolder: string = 'web'
): Promise<string> => {
  const fileExtension = path.extname(sourcePath)
  const fileType = fileExtension.replace('.', '').toUpperCase()
  const fileName = getAssetServiceFileName(sourcePath)
  const base64string = await base64EncodeFile(sourcePath)

  const serviceContent = await getWebServiceContent(
    base64string,
    fileType,
    streamWebFolder
  )

  await createFile(path.join(destinationPath, fileName), serviceContent)

  return fileName
}
