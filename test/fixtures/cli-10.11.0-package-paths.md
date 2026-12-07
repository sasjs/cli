# Published CLI package baseline

`cli-10.11.0-package-paths.txt` lists the regular-file paths in the published
`@sasjs/cli@10.11.0` tarball, relative to its `package/` directory, sorted. The
registry tarball has SHA-1 `ecf5f5903d6fafea8d9c22a82db2a68741fc0e29` and
SHA-512 integrity `sha512-IoS0wN1/AnYxDFm7xXNMgYntrjxxLc7Y5j0cVBqOEDFGW1udYBAPe9BHadmwpQsnb4t3hnxP9HPXa+Kg5MR/Bw==`.

The packaging test protects these paths and follows statically written relative
CommonJS `require` calls from their JavaScript files through the packed files.
It does not prove dynamic imports, external packages, or spec execution. Do not
remove or update baseline paths merely to make the test pass: their removal
requires an explicit compatibility decision. For a future release baseline,
verify the registry tarball and append newly published paths to the inventory.
