import { execFileSync, execSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import ts from 'typescript'

it('preserves published paths and their relative JavaScript dependencies', () => {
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
    const packages: {
      name: string
      filename: string
      files: { path: string }[]
    }[] = Array.isArray(result) ? result : Object.values(result)
    expect(packages).toHaveLength(1)
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8')
    )
    expect(packages[0].name).toBe(packageJson.name)
    const files = new Set(packages[0].files.map(({ path }) => path))
    execFileSync('tar', [
      '-xzf',
      path.join(destination, packages[0].filename),
      '-C',
      destination
    ])
    const extracted = path.join(destination, 'package')
    const baseline = fs
      .readFileSync(
        path.join(root, 'test/fixtures/cli-10.11.0-package-paths.txt'),
        'utf8'
      )
      .trim()
      .split('\n')
    expect(baseline.length).toBeGreaterThan(800)
    expect(baseline.filter((file) => !files.has(file))).toEqual([])

    // These non-JavaScript files are copied by the published build spec and
    // the request fixture helper. Static require traversal cannot see them.
    const testFixtures = 'commands/compile/internal/spec/testFiles/tests'
    for (const file of [
      'testinit.sas',
      'testterm.sas',
      'testsetup.sas',
      'sub/testteardown.sas'
    ]) {
      const packed = `build/${testFixtures}/${file}`
      if (!files.has(packed))
        throw new Error(`Missing packed fixture: ${packed}`)
      expect(fs.readFileSync(path.join(extracted, packed), 'utf8')).toBe(
        fs.readFileSync(path.join(root, 'src', testFixtures, file), 'utf8')
      )
    }

    // Walk relative require edges starting at every published JavaScript path.
    // Compare to the pack list rather than the build directory: excluded files
    // still exist locally, but are absent when a consumer installs the tarball.
    const pending = baseline.filter((file) => /\.(?:c?js)$/.test(file))
    const visited = new Set<string>()
    const missing: string[] = []
    while (pending.length) {
      const file = pending.pop()!
      if (visited.has(file) || !files.has(file)) continue
      visited.add(file)
      const source = ts.createSourceFile(
        file,
        fs.readFileSync(path.join(extracted, file), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS
      )
      const walk = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'require' &&
          node.arguments.length === 1 &&
          ts.isStringLiteral(node.arguments[0]) &&
          node.arguments[0].text.startsWith('.')
        ) {
          const target = path.posix
            .normalize(
              path.posix.join(path.posix.dirname(file), node.arguments[0].text)
            )
            .replace(/\/$/, '')
          const resolved = [
            target,
            `${target}.js`,
            `${target}.json`,
            `${target}.node`,
            `${target}/index.js`,
            `${target}/index.json`
          ].find((candidate) => files.has(candidate))
          if (resolved) pending.push(resolved)
          else missing.push(`${file} -> ${node.arguments[0].text}`)
        }
        ts.forEachChild(node, walk)
      }
      walk(source)
    }
    expect(visited.size).toBeGreaterThan(300)
    expect(missing).toEqual([])
  } finally {
    fs.rmSync(destination, { recursive: true, force: true })
  }
})
