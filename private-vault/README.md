# Private suites

Keep synthetic held-out YAML here and run `narrowgrant validate --scenarios private-vault/suite.yaml`.
For programmatic suites implement `VaultProvider.load()` returning an array of parsed scenario objects and call `loadVault(provider)`.

Files here other than this README are ignored and excluded from the npm package. Keep generated reports and traces private too. JSON includes full scenarios and SARIF includes task and remediation text.
