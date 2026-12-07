import { execSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

it('does not package the integration fixture helpers and specs', () => {
  const root = path.resolve(__dirname, '../../..')
  const destination = fs.mkdtempSync(
    path.join(os.tmpdir(), 'cli-fixture-pack-')
  )
  try {
    const result = JSON.parse(
      execSync('npm pack --json', {
        cwd: root,
        env: { ...process.env, npm_config_pack_destination: destination },
        encoding: 'utf8'
      })
    )
    const packages: { name: string; files: { path: string }[] }[] =
      Array.isArray(result) ? result : Object.values(result)
    expect(packages).toHaveLength(1)
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8')
    )
    expect(packages[0].name).toBe(packageJson.name)
    const files = packages[0].files.map(({ path }) => path)
    expect(files).toContain('build/index.js')
    const fixtureModules = [
      'utils/jobOutputCases',
      'utils/testFixtureBuild',
      'utils/viyaFixture',
      'utils/spec/fixtureAdapterContext.integration.spec',
      'utils/spec/fixtureAdapterContextProbe',
      'utils/spec/fixturePackage.spec',
      'utils/spec/jobOutputFreshness.spec',
      'utils/spec/viyaTestBuild.spec',
      'commands/build/spec/cb.spec.server.viya',
      'commands/flow/spec/flow.spec.server.viya',
      'commands/job/spec/job.spec.server.viya',
      'commands/job/spec/jobExitHarness',
      'commands/job/spec/jobExitHarness.spec',
      'commands/request/spec/request.spec.server.sas9',
      'commands/request/spec/request.spec.server.viya'
    ]
    const fixtureArtifacts = files.filter((file) =>
      fixtureModules.some((module) => file.startsWith(`build/${module}.`))
    )
    expect(fixtureArtifacts).toEqual([])
  } finally {
    fs.rmSync(destination, { recursive: true, force: true })
  }
})
