// SASJS_MOCK_OUTCOME: completed
// The launch message the streaming macro writes. The spec asserts it verbatim,
// including the indentation, so the twin reproduces it: Viya's own message, then
// four indented blank lines, then the clickme link under the same indent. appLoc
// comes from `_program`, which the runtime puts in scope from the job variables.
const indent = '      '
const appLoc = String(_program).replace(/\/[^/]*$/, '')

console.log(
  [
    'SASjs Streaming App Created! Check it out here:',
    indent,
    indent,
    indent,
    indent,
    `${indent}your-sas-server.com/SASJobExecution?_FILE=${appLoc}/clickme.html`
  ].join('\n')
)
