import SASjs from '@sasjs/adapter/node'

/**
 * Deletes folder.
 * @param {string} path - folder path.
 * @param {object} sasjs - configuration object of SAS adapter.
 * @param {string} accessToken - an access token for an authorized user.
 */
export const deleteFolder = async (
  path: string,
  sasjs: SASjs,
  accessToken: string
) => {
  const deletedFolder = await sasjs
    .deleteFolder(path, accessToken)
    .catch(() => {
      process.logger?.error(
        'Folder deletion failed. Check server permissions and connectivity.'
      )
      throw new Error('Folder deletion failed.')
    })

  if (!deletedFolder) {
    process.logger?.error(
      'Folder deletion failed. Check server permissions and connectivity.'
    )
    throw new Error('Folder deletion failed.')
  }
  if (deletedFolder) {
    process.logger?.success(`Folder '${path}' has been moved to 'Recycle Bin'.`)
  }
}
