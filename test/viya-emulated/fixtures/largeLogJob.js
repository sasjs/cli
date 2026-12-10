// Synthetic test fixture, not SAS execution. Input variables are supplied by the client.
for (let i = 1; i <= 21000; i++) console.log(`x=${i}`)
console.log(`GLOBAL TEST_VAR_1 ${test_var_1}`)
console.log(`GLOBAL TEST_VAR_2 ${test_var_2}`)
_webout = JSON.stringify({})
