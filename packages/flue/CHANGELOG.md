# Changelog

## 0.1.0 (2026-12-21)


### ⚠ BREAKING CHANGES

* **mcpx:** trim the public API surface and add mcpxSettingsOf ([#265](https://github.com/abinnovision/payloadcms-commons/issues/265))
* **mcpx:** replace presets with OAuth scopes and Payload access ([#255](https://github.com/abinnovision/payloadcms-commons/issues/255))
* **mcpx:** authenticate MCP through Payload strategies and OAuth connections ([#242](https://github.com/abinnovision/payloadcms-commons/issues/242))
* **flue:** replace managed mcpx keys with thread-scoped agent tokens ([#228](https://github.com/abinnovision/payloadcms-commons/issues/228))
* **mcpx:** accept capabilities from Payload auth strategies ([#227](https://github.com/abinnovision/payloadcms-commons/issues/227))

### Features

* **flue:** add chat attachments and agent uploads ([#209](https://github.com/abinnovision/payloadcms-commons/issues/209)) ([04c54dd](https://github.com/abinnovision/payloadcms-commons/commit/04c54dd1094d861a3b7cd0521b34cfc576954237))
* **flue:** add Flue agents plugin for Payload 4 ([#203](https://github.com/abinnovision/payloadcms-commons/issues/203)) ([3aae144](https://github.com/abinnovision/payloadcms-commons/commit/3aae144b6439738581f3dac9e00bc413c318b7ae))
* **flue:** deliver chat files through an app-owned upload collection ([#225](https://github.com/abinnovision/payloadcms-commons/issues/225)) ([89d3e42](https://github.com/abinnovision/payloadcms-commons/commit/89d3e42233c23358c18bc685954fefd4c66057bc))
* **flue:** replace managed mcpx keys with thread-scoped agent tokens ([#228](https://github.com/abinnovision/payloadcms-commons/issues/228)) ([ae52add](https://github.com/abinnovision/payloadcms-commons/commit/ae52adde63e8ed27a2477831c80f7c1b63378e00))
* **flue:** sync the open document with agent edits ([#216](https://github.com/abinnovision/payloadcms-commons/issues/216)) ([ffa7d9c](https://github.com/abinnovision/payloadcms-commons/commit/ffa7d9caef9b1496fd5afd7da7adbd6a016ddd01))
* **flue:** wait for dispatched runs to settle ([#215](https://github.com/abinnovision/payloadcms-commons/issues/215)) ([5b80423](https://github.com/abinnovision/payloadcms-commons/commit/5b80423ac546f90d05ffd2a041bc881ec20d19e1))
* **mcpx:** accept capabilities from Payload auth strategies ([#227](https://github.com/abinnovision/payloadcms-commons/issues/227)) ([eb6851d](https://github.com/abinnovision/payloadcms-commons/commit/eb6851d6b9a7308740a11338f3f039fd294dbc56))
* **mcpx:** authenticate MCP through Payload strategies and OAuth connections ([#242](https://github.com/abinnovision/payloadcms-commons/issues/242)) ([03604d1](https://github.com/abinnovision/payloadcms-commons/commit/03604d1bedf228875eb586aff265bc7fbeeb8abd))
* **mcpx:** replace presets with OAuth scopes and Payload access ([#255](https://github.com/abinnovision/payloadcms-commons/issues/255)) ([07e4985](https://github.com/abinnovision/payloadcms-commons/commit/07e4985da123934303e018acff830fe730f3537f))


### Bug Fixes

* **flue:** pin payload devDependencies instead of linking example-v4 ([#206](https://github.com/abinnovision/payloadcms-commons/issues/206)) ([69ae1ef](https://github.com/abinnovision/payloadcms-commons/commit/69ae1ef58db560eb0f5840daebf8e90f2d540573))
* **flue:** render GitHub-flavored Markdown in the chat drawer ([#213](https://github.com/abinnovision/payloadcms-commons/issues/213)) ([eeb050c](https://github.com/abinnovision/payloadcms-commons/commit/eeb050ca7617209164cf6d515541afe55a1c8863))
* **mcpx:** drop the 2.x API key collection ([#250](https://github.com/abinnovision/payloadcms-commons/issues/250)) ([2d8686f](https://github.com/abinnovision/payloadcms-commons/commit/2d8686f940f30b1d50cedcf8e7a3be2573888fe6))


### Code Refactoring

* **mcpx:** trim the public API surface and add mcpxSettingsOf ([#265](https://github.com/abinnovision/payloadcms-commons/issues/265)) ([4bc832d](https://github.com/abinnovision/payloadcms-commons/commit/4bc832d37466957e0ddd1af1e8b209342bb49c9c))
