import path from 'path'
import fs from 'fs'
import { copy, Target } from '@sasjs/utils'
import { build } from '../commands/build/build'
import { compile } from '../commands/compile/compile'

export const buildTestFixture = async (target: Target) => {
  await compile(target)
  await build(target)
}

export const buildRequestTestFixture = async (target: Target) => {
  await copy(
    path.join(__dirname, '../commands/compile/internal/spec/testFiles/tests'),
    path.join(process.projectDir, 'tests')
  )
  await compile(target)
  // Request fixtures do not run the generic suite setup/teardown. Keep their
  // sources and the test init/term files available when compiling real tests.
  for (const file of ['testsetup.sas', 'testteardown.sas']) {
    await fs.promises.rm(
      path.join(process.sasjsConstants.buildDestinationTestFolder, file),
      { force: true }
    )
  }
  await build(target)
}
