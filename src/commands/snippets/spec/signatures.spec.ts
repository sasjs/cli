import { execFileSync, spawnSync } from 'child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { generateSnippets } from '../snippets'
import { setConstants } from '../../../utils'

describe('snippet signatures', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'sasjs-snippets-'))
    await mkdir(path.join(root, 'macros'))
    await setConstants(false)
    process.projectDir = root
  })
  afterEach(async () => rm(root, { recursive: true, force: true }))

  async function body(name: string, source: string): Promise<string> {
    await writeFile(path.join(root, 'macros', `${name}.sas`), source)
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    return snippets[name].body
  }

  it.each(['datalines', 'cards', 'datalines4', 'cards4'])(
    'ignores %s data even when it contains SAS syntax and unmatched quotes',
    async (statement) => {
      const end = statement.endsWith('4') ? ';;;;' : ';'
      expect(
        await body(
          'records',
          `data work.records; input text $char80.;\n${statement};\n%macro records(fake); ' unmatched\n${end}\nrun;\n%macro records(real); %mend;`
        )
      ).toBe('%records(${1:real})')
    }
  )

  it.each(['lines', 'lines4', 'LINES', 'LINES4'])(
    'ignores %s inline data containing a fake declaration',
    async (statement) => {
      const end = statement.toLowerCase().endsWith('4') ? ';;;;' : ';'
      expect(
        await body(
          'records',
          `data work.records; input text $char80.;\n${statement};\n%macro records(fake);\n${end}\nrun;\n%macro records(real); %mend;`
        )
      ).toBe('%records(${1:real})')
    }
  )

  it.each(['datalines', 'cards', 'lines'])(
    'finds the next macro after an indented %s terminator',
    async (statement) => {
      expect(
        await body(
          'records',
          `data work.records; input text $char80.;\r\n${statement};\r\nplain data\r\n  ;\r\nrun;\r\n%macro records(real); %mend;`
        )
      ).toBe('%records(${1:real})')
    }
  )

  it.each(['datalines4', 'cards4', 'lines4'])(
    'keeps indented four semicolons as %s data until the column-one terminator',
    async (statement) => {
      expect(
        await body(
          'records',
          `data work.records; input text $char80.;\n${statement};\n  ;;;;\n%macro records(fake);\n;;;;\nrun;\n%macro records(real); %mend;`
        )
      ).toBe('%records(${1:real})')
    }
  )

  it.each([
    ['datalines', ';', '\n'],
    ['cards', '  ;', '\r\n'],
    ['lines', ';', '\r\n'],
    ['datalines4', ';;;;', '\n'],
    ['cards4', ';;;;', '\r\n'],
    ['lines4', ';;;;', '\n']
  ])(
    'finds a macro on the same line as the %s terminator',
    async (statement, end, newline) => {
      expect(
        await body(
          'records',
          [
            `data work.records; input text $char80.; ${statement};`,
            '%macro records(fake);',
            `${end} %macro records(real); %mend;`
          ].join(newline)
        )
      ).toBe('%records(${1:real})')
    }
  )

  it('generates a signature after consecutive block comments without timing out', async () => {
    await writeFile(
      path.join(root, 'macros', 'comments.sas'),
      ';\n' + '/* a */\n'.repeat(30) + '%macro comments(real); %mend;'
    )
    const modulePath = path.resolve(__dirname, '../snippets.ts')
    const runner = `
      process.projectDir = process.argv[1];
      process.sasjsConstants = { buildDestinationResultsFolder: process.argv[1] };
      require(process.argv[2]).generateSnippets([process.argv[1] + '/macros'], 'output.json')
        .catch(error => { console.error(error); process.exitCode = 1 });
    `
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        require.resolve('ts-node/register/transpile-only'),
        '-e',
        runner,
        root,
        modulePath
      ],
      { encoding: 'utf8', timeout: 5000 }
    )
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.comments.body).toBe('%comments(${1:real})')
  })

  it('recognizes a data statement after a SAS block comment', async () => {
    expect(
      await body(
        'records',
        'data work.records; input text $char80.; /* first */\n/** second **/ datalines;\n%macro records(fake);\n;\nrun;\n%macro records(real); %mend;'
      )
    ).toBe('%records(${1:real})')
  })

  it.each([
    '%macro ambiguous(first); %mend; %macro ambiguous(second); %mend;',
    '%macro ambiguous(first); %macro ambiguous(second); %mend; %mend;',
    '%macro wrapper(); %macro ambiguous(second); %mend; %mend;'
  ])(
    'falls back for repeated or nested matching declarations',
    async (source) => {
      expect(await body('ambiguous', source)).toBe('%ambiguous($1)')
    }
  )

  it('uses keyword placeholders and a final tab stop for empty declarations', async () => {
    expect(
      await body('keywords', '%macro keywords(foo=1, bar=%str(a,b));')
    ).toBe('%keywords(foo = ${1:foo}, bar = ${2:bar})')
    expect(await body('empty', '%macro empty();')).toBe('%empty($0)')
    expect(await body('bare', '%macro bare;')).toBe('%bare($0)')
  })

  it('excludes files without a matching macro declaration', async () => {
    await expect(body('report.v2', '%macro reportXv2(arg);')).rejects.toBe(
      'No VS Code snippets has been found.'
    )
  })

  it.each([
    '<h4> Example </h4>\n%brief(example)',
    '<pre>\n%brief(example)\n</pre>',
    'Example:\n%brief(example)'
  ])('stops brief before headings and examples', async (section) => {
    await writeFile(
      path.join(root, 'macros', 'brief.sas'),
      `/**\n  @brief Explanation\n  continued\n  ${section}\n*/\n%macro brief(); %mend;`
    )
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.brief.description).toEqual('Explanation continued')
  })

  it.each([
    '/** @param [in] value Details */\n%macro param(value); %mend;',
    '/**\n * @param value Details **/ %macro param(value); %mend;'
  ])(
    'removes inline comment terminators from parameter descriptions',
    async (source) => {
      await writeFile(path.join(root, 'macros', 'param.sas'), source)
      await generateSnippets([path.join(root, 'macros')], 'output.json')
      const snippets = JSON.parse(
        await readFile(path.join(root, 'output.json'), 'utf8')
      )
      expect(snippets.param.description).toEqual('Params:\n- value Details')
    }
  )

  it('stops the brief at the Doxygen block terminator', async () => {
    await writeFile(
      path.join(root, 'macros', 'brief.sas'),
      '/**\n  @brief Explanation\n**/\n%macro brief();'
    )
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.brief.description).toEqual('Explanation')
  })

  it.each([
    '/**\n  @brief Explanation */\n%macro brief();',
    '/** \\brief Explanation */ %macro brief();\n%put leaked;',
    '/**\n  @brief Explanation\n  continued */ %macro brief();\n%put leaked;'
  ])('stops brief text at an inline block terminator', async (source) => {
    await writeFile(path.join(root, 'macros', 'brief.sas'), source)
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.brief.description).toEqual(
      source.includes('continued') ? 'Explanation continued' : 'Explanation'
    )
  })

  it('generates signature snippets and fallback through the public CLI', async () => {
    await mkdir(path.join(root, 'sasjs'))
    await mkdir(path.join(root, 'macros', 'nested'))
    await writeFile(
      path.join(root, 'sasjs', 'sasjsconfig.json'),
      JSON.stringify({
        macroFolders: ['macros'],
        defaultTarget: 'local',
        targets: [
          {
            name: 'local',
            serverType: 'SASJS',
            serverUrl: 'http://localhost:5000',
            appLoc: '/test'
          }
        ]
      })
    )
    await writeFile(
      path.join(root, 'macros', 'nested', 'actual.sas'),
      '%macro actual(one, option=default); %mend;'
    )
    await writeFile(path.join(root, 'macros', 'plain.sas'), 'data work.x; run;')
    execFileSync(
      process.execPath,
      [
        '-r',
        require.resolve('ts-node/register/transpile-only'),
        path.resolve(__dirname, '../../../../src/index.ts'),
        'snippets',
        '-o',
        'output.json'
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          TS_NODE_PROJECT: path.resolve(__dirname, '../../../../tsconfig.json')
        }
      }
    )
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.actual).toEqual({
      prefix: '%actual',
      body: '%actual(${1:one}, option = ${2:option})',
      description: ''
    })
    expect(snippets.plain).toBeUndefined()
  })

  it('does not parse declarations inside unterminated comments', async () => {
    await expect(
      body('unfinished', '/* %macro unfinished(fake);')
    ).rejects.toBe('No VS Code snippets has been found.')
  })

  it('falls back for positional parameters after keyword parameters', async () => {
    expect(
      await body('badorder', '%macro badorder(opt=default, required);')
    ).toBe('%badorder($1)')
  })

  it('falls back when a keyword name is repeated', async () => {
    expect(await body('duplicate', '%macro duplicate(arg, ARG=);')).toBe(
      '%duplicate($1)'
    )
  })

  it('preserves an entirely quoted keyword default as an optional parameter', async () => {
    expect(
      await body('quoteddefault', '%macro quoteddefault(option="value");')
    ).toBe('%quoteddefault(option = ${1:option})')
  })

  it.each(['a,', ',a', 'a,,b', ','])(
    'falls back for an empty parameter segment: %s',
    async (params) => {
      expect(
        await body('emptysegment', `%macro emptysegment(${params});`)
      ).toBe('%emptysegment($1)')
    }
  )

  it('falls back if parameter syntax is malformed rather than guessing', async () => {
    expect(await body('bad', '%macro bad(a, weird-key=value);')).toBe(
      '%bad($1)'
    )
  })

  it('ignores macro comment text past a masked semicolon', async () => {
    expect(
      await body('test', '%* text %; %macro test(wrong); %macro test(right);')
    ).toBe('%test(${1:right})')
  })

  it('handles quoted semicolons in macro comments', async () => {
    expect(
      await body(
        'quotedcomment',
        '%* "a;%macro quotedcomment(wrong);b"; %macro quotedcomment(real);'
      )
    ).toBe('%quotedcomment(${1:real})')
  })

  it('finds a declaration when comments separate its tokens', async () => {
    expect(
      await body(
        'commented',
        '%macro/* gap */ commented( first /*note*/, %* hi; second, opt=1 );'
      )
    ).toBe('%commented(${1:first}, ${2:second}, opt = ${3:opt})')
  })

  it('reads starred backslash Doxygen brief and parameter tags', async () => {
    await writeFile(
      path.join(root, 'macros', 'doxy.sas'),
      '/**\n * \\brief Summary\n * continued\n * \\param[in] value Details\n */\n%macro doxy(value);'
    )
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.doxy.description).toEqual(
      'Summary continued\n\nParams:\n- value Details'
    )
  })

  it.each(['<h4> Example </h4>', '%put example;'])(
    'does not include an example following a parameter description: %s',
    async (example) => {
      await writeFile(
        path.join(root, 'macros', 'docs.sas'),
        `/**\n * @param value explanation\n * ${example}\n * omitted\n */\n%macro docs(value);`
      )
      await generateSnippets([path.join(root, 'macros')], 'output.json')
      const snippets = JSON.parse(
        await readFile(path.join(root, 'output.json'), 'utf8')
      )
      expect(snippets.docs.description).toBe('Params:\n- value explanation')
    }
  )

  it('includes wrapped parameter descriptions through the final line before the comment closes', async () => {
    await writeFile(
      path.join(root, 'macros', 'wrapped.sas'),
      '/**\n * @brief Summary\n * @param first Initial words\n *   continued words\n * @param second More words\n *   final words */\n%macro wrapped(first, second=); %mend;'
    )
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.wrapped.description).toBe(
      'Summary\n\nParams:\n- first Initial words continued words\n- second More words final words'
    )
  })

  it('includes multiline brief text and preserves parameter descriptions', async () => {
    await writeFile(
      path.join(root, 'macros', 'docs.sas'),
      `/**
  @brief First line
    second line
  @param value description
  @details ignored
*/
%macro docs(value); %mend;`
    )
    await generateSnippets([path.join(root, 'macros')], 'output.json')
    const snippets = JSON.parse(
      await readFile(path.join(root, 'output.json'), 'utf8')
    )
    expect(snippets.docs.description).toEqual(
      'First line second line\n\nParams:\n- value description'
    )
  })

  it('preserves masked quote characters in macro quoting', async () => {
    expect(
      await body('mask', "%macro mask(x, y=%str(%'), z=); %put 'later'; %mend;")
    ).toBe('%mask(${1:x}, y = ${2:y}, z = ${3:z})')
  })

  it('falls back for an unparseable matching declaration', async () => {
    expect(
      await body('broken', '%macro broken(a, %unknown(foo)); %mend;')
    ).toBe('%broken($1)')
  })

  it('accepts declarations with macro options and without parentheses', async () => {
    expect(await body('alpha', '%macro alpha / minoperator; %mend;')).toBe(
      '%alpha($0)'
    )
    expect(
      await body('beta', '%macro beta(x, optional=) / des="test"; %mend;')
    ).toBe('%beta(${1:x}, optional = ${2:optional})')
  })

  it('handles nested and masked punctuation in keyword defaults', async () => {
    expect(
      await body(
        'mix',
        `%macro mix(first, opt=%str(a,%(b%)), other="x,y)", second=);
%mend;`
      )
    ).toBe(
      '%mix(${1:first}, opt = ${2:opt}, other = ${3:other}, second = ${4:second})'
    )
  })

  it('falls back when execution-time quoting contains a declaration', async () => {
    expect(
      await body(
        'dynamic',
        '%let x=%bquote(%macro dynamic(uncertain);); %macro dynamic(real);'
      )
    ).toBe('%dynamic($1)')
  })

  it('ignores declarations inside macro-quoted text', async () => {
    expect(
      await body(
        'fake',
        '%let x=%nrstr(%macro fake(wrong);); %macro fake(real);'
      )
    ).toBe('%fake(${1:real})')
  })

  it('ignores fake declarations in comments and strings', async () => {
    expect(
      await body(
        'demo',
        `/* %macro demo(wrong); */
%* %macro demo(also_wrong);
%let x="%macro demo(nope);";
%macro demo(real); %mend;`
      )
    ).toBe('%demo(${1:real})')
  })

  it('uses named positional and keyword parameters without inserting defaults', async () => {
    expect(
      await body('Report', '%macro report(data, column, debug=0); %mend;')
    ).toBe('%Report(${1:data}, ${2:column}, debug = ${3:debug})')
  })
})
