import fs from 'fs'
import os from 'os'
import path from 'path'
import { copy, ServerType, Target } from '@sasjs/utils'
import { FileTree } from '@sasjs/utils/types'
import { buildRequestTestFixture, buildTestFixture } from '../testFixtureBuild'
import { createTestApp, generateTestTarget, removeTestApp } from '../test'

const specs = path.resolve(__dirname, '../../commands')

const serviceAt = (tree: FileTree, segments: string[]) => {
  let members = tree.members
  for (const segment of segments) {
    const member = members.find((item) => item.name === segment)
    if (!member) throw new Error(`Missing fixture pack member ${segment}`)
    if (segment === segments[segments.length - 1]) {
      if (!('code' in member)) throw new Error(`${segment} is not a service`)
      return member
    }
    if (!('members' in member)) throw new Error(`${segment} is not a folder`)
    members = member.members
  }
  throw new Error('Empty fixture path')
}

describe('integration fixture build', () => {
  let parent: string
  const name = 'fixture'

  beforeEach(async () => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), 'viya-test-build-'))
    await createTestApp(parent, name)
  })

  afterEach(async () => {
    await removeTestApp(parent, name)
    fs.rmSync(parent, { recursive: true, force: true })
  })

  it.each([
    [ServerType.SasViya, '%macro mv_webout'],
    [ServerType.Sas9, '%macro mm_webout']
  ])(
    'packages request services for %s with compiled webout',
    async (serverType, webout) => {
      const target = generateTestTarget(
        name,
        '/fixture',
        {
          serviceFolders: ['sasjs/runRequest'],
          initProgram: '',
          termProgram: '',
          macroVars: {}
        },
        serverType as ServerType
      )
      await copy(
        path.join(specs, 'request/spec/runRequest'),
        path.join(process.projectDir, 'sasjs/runRequest')
      )
      const testSource = path.join(
        process.projectDir,
        'sasjs/runRequest/local.test.sas'
      )
      fs.writeFileSync(testSource, '%put request fixture test;\n')
      await expect(buildRequestTestFixture(target)).resolves.toBeUndefined()
      const pack = JSON.parse(
        fs.readFileSync(
          path.join(process.projectDir, 'sasjsbuild', `${name}.json`),
          'utf8'
        )
      )
      const code = serviceAt(pack, ['services', 'runRequest', 'sendArr']).code
      expect(code).toContain(webout)
      expect(code).toContain('%webout(FETCH)')
      expect(code).toContain('%webout(ARR,&table)')
      const testMembers = pack.members
        .find((member: any) => member.name === 'tests')
        .members.map((member: any) => member.name)
      expect(testMembers).not.toContain('testsetup')
      expect(testMembers).not.toContain('testteardown')
      expect(fs.readFileSync(testSource, 'utf8')).toBe(
        '%put request fixture test;\n'
      )
      const testCode = serviceAt(pack, [
        'tests',
        'services',
        'runRequest',
        'local.test'
      ]).code
      expect(testCode).toContain('%put request fixture test;')
      expect(testCode).toContain('%put testing, init;')
      expect(testCode).toContain('%put testing, termed;')
    }
  )

  it.each(['job', 'flow'])(
    'packages the %s fixtures after compiling them',
    async (suite) => {
      const target = new Target({
        name,
        serverType: ServerType.SasViya,
        serverUrl: 'http://127.0.0.1',
        appLoc: '/fixture',
        serviceConfig: {
          serviceFolders: [
            'sasjs/testServices',
            'sasjs/testJob',
            'sasjs/services'
          ],
          initProgram: 'sasjs/testServices/serviceinit.sas',
          termProgram: 'sasjs/testServices/serviceterm.sas',
          macroVars: {}
        },
        jobConfig: {
          jobFolders: ['sasjs/testJob'],
          initProgram: 'sasjs/testServices/serviceinit.sas',
          termProgram: 'sasjs/testServices/serviceterm.sas',
          macroVars: {}
        }
      })
      for (const fixture of ['testJob', 'testServices']) {
        await copy(
          path.join(specs, suite, 'spec', fixture),
          path.join(process.projectDir, 'sasjs', fixture)
        )
      }

      const jobSource = fs
        .readFileSync(
          path.join(process.projectDir, 'sasjs/testJob/job.sas'),
          'utf8'
        )
        .trim()
      expect(jobSource).not.toBe('')
      await expect(buildTestFixture(target)).resolves.toBeUndefined()
      const pack = JSON.parse(
        fs.readFileSync(
          path.join(process.projectDir, 'sasjsbuild', `${name}.json`),
          'utf8'
        )
      )
      const job = serviceAt(pack, ['jobs', 'testJob', 'job']).code
      const service = serviceAt(pack, ['services', 'testJob', 'job']).code
      expect(job).toContain('* Job Variables start;')
      expect(job).toContain('* JobInit start;')
      expect(job).toContain('* JobTerm start;')
      expect(job).toContain('%macro mf_abort')
      expect(job).toContain('%macro mf_existds')
      expect(job).toContain(jobSource)
      expect(job).not.toContain('%macro mv_webout')
      expect(service).toContain('%macro mv_webout')
      expect(service).toContain('* ServiceInit start;')
      expect(service).toContain('* ServiceTerm start;')
      expect(service).toContain('%macro mf_abort')
      expect(service).toContain('%macro mf_existds')
      expect(service).toContain(jobSource)
    }
  )
})
