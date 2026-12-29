# Changelog

## [3.0.0](https://github.com/abinnovision/payloadcms-commons/compare/payloadcms-mcpx-v2.1.0...payloadcms-mcpx-v3.0.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **mcpx:** refuse createMcpxClient without a known scope ([#274](https://github.com/abinnovision/payloadcms-commons/issues/274))
* **mcpx:** add a machine-readable code to tool error results ([#268](https://github.com/abinnovision/payloadcms-commons/issues/268))
* **mcpx:** type slugs, scopes and operations from the Payload config ([#267](https://github.com/abinnovision/payloadcms-commons/issues/267))
* **mcpx:** trim the public API surface and add mcpxSettingsOf ([#265](https://github.com/abinnovision/payloadcms-commons/issues/265))
* **mcpx:** replace presets with OAuth scopes and Payload access ([#255](https://github.com/abinnovision/payloadcms-commons/issues/255))
* **mcpx:** run annotated collection and global endpoints through runAction ([#244](https://github.com/abinnovision/payloadcms-commons/issues/244))
* **mcpx:** authenticate MCP through Payload strategies and OAuth connections ([#242](https://github.com/abinnovision/payloadcms-commons/issues/242))
* **mcpx:** accept capabilities from Payload auth strategies ([#227](https://github.com/abinnovision/payloadcms-commons/issues/227))
* **mcpx:** support Payload 4 ([#196](https://github.com/abinnovision/payloadcms-commons/issues/196))

### Features

* **mcpx:** accept capabilities from Payload auth strategies ([#227](https://github.com/abinnovision/payloadcms-commons/issues/227)) ([eb6851d](https://github.com/abinnovision/payloadcms-commons/commit/eb6851d6b9a7308740a11338f3f039fd294dbc56))
* **mcpx:** add a machine-readable code to tool error results ([#268](https://github.com/abinnovision/payloadcms-commons/issues/268)) ([d353707](https://github.com/abinnovision/payloadcms-commons/commit/d3537071f279ad2c15e269ff7139d2da47537172))
* **mcpx:** add an in-process MCP client under ./local ([#140](https://github.com/abinnovision/payloadcms-commons/issues/140)) ([95856c0](https://github.com/abinnovision/payloadcms-commons/commit/95856c0102c2bc383e3c15a04f563d9b0e12446a))
* **mcpx:** add change sets that agents propose and a person approves [ABIS-79] ([#263](https://github.com/abinnovision/payloadcms-commons/issues/263)) ([19838a6](https://github.com/abinnovision/payloadcms-commons/commit/19838a63d438e93935661154a5dd14afe8f27fb1))
* **mcpx:** add upstream MCP tool proxy subpath ([#252](https://github.com/abinnovision/payloadcms-commons/issues/252)) ([bd2638b](https://github.com/abinnovision/payloadcms-commons/commit/bd2638b29a9697002c377d288073e202a060fcee))
* **mcpx:** authenticate MCP through Payload strategies and OAuth connections ([#242](https://github.com/abinnovision/payloadcms-commons/issues/242)) ([03604d1](https://github.com/abinnovision/payloadcms-commons/commit/03604d1bedf228875eb586aff265bc7fbeeb8abd))
* **mcpx:** let clients add files to collections they cannot change ([#312](https://github.com/abinnovision/payloadcms-commons/issues/312)) ([7504fa0](https://github.com/abinnovision/payloadcms-commons/commit/7504fa0580c09aa7ecc1799e5f6b5953a6ca32a2))
* **mcpx:** let MCP clients see an image and set its focal point [ABIS-77] ([#262](https://github.com/abinnovision/payloadcms-commons/issues/262)) ([eea324a](https://github.com/abinnovision/payloadcms-commons/commit/eea324af23a32648972d9a6510c3ff9030240f54))
* **mcpx:** replace presets with OAuth scopes and Payload access ([#255](https://github.com/abinnovision/payloadcms-commons/issues/255)) ([07e4985](https://github.com/abinnovision/payloadcms-commons/commit/07e4985da123934303e018acff830fe730f3537f))
* **mcpx:** return action answers from apply and refusal reasons to the agent ([#309](https://github.com/abinnovision/payloadcms-commons/issues/309)) ([9d6e8ed](https://github.com/abinnovision/payloadcms-commons/commit/9d6e8ed7dd7c307e5e1ab5415650a71a8726a0a4))
* **mcpx:** return Payload 4 LLM instructions from describeSchema ([#247](https://github.com/abinnovision/payloadcms-commons/issues/247)) ([2bc2379](https://github.com/abinnovision/payloadcms-commons/commit/2bc237993517fab243810517c69ea02d2d7fa247))
* **mcpx:** run annotated collection and global endpoints through runAction ([#244](https://github.com/abinnovision/payloadcms-commons/issues/244)) ([b62a8d2](https://github.com/abinnovision/payloadcms-commons/commit/b62a8d2dd41436bb68a0b99aba22a28444bdec91))
* **mcpx:** support Payload 4 ([#196](https://github.com/abinnovision/payloadcms-commons/issues/196)) ([de906d5](https://github.com/abinnovision/payloadcms-commons/commit/de906d53a15617beedb21758c9e2f93ffa575b2a))
* **mcpx:** type slugs, scopes and operations from the Payload config ([#267](https://github.com/abinnovision/payloadcms-commons/issues/267)) ([2a04a5f](https://github.com/abinnovision/payloadcms-commons/commit/2a04a5fc8a1c70674e4e92e5a9839fff06ceb594))


### Bug Fixes

* **mcpx:** drop the 2.x API key collection ([#250](https://github.com/abinnovision/payloadcms-commons/issues/250)) ([2d8686f](https://github.com/abinnovision/payloadcms-commons/commit/2d8686f940f30b1d50cedcf8e7a3be2573888fe6))
* **mcpx:** keep the propose scope when editing a connection ([#264](https://github.com/abinnovision/payloadcms-commons/issues/264)) ([9cfa52b](https://github.com/abinnovision/payloadcms-commons/commit/9cfa52b1b4a47da0c931cfbe8f2e3923292b5d40))
* **mcpx:** list publish only where the publish rule allows it ([#272](https://github.com/abinnovision/payloadcms-commons/issues/272)) ([ca069a9](https://github.com/abinnovision/payloadcms-commons/commit/ca069a90a35765b6edde0eb1c37e860e8bbaec85))
* **mcpx:** refuse change sets from a revoked connection ([#273](https://github.com/abinnovision/payloadcms-commons/issues/273)) ([24d6253](https://github.com/abinnovision/payloadcms-commons/commit/24d62530a4bad031ef1db75974101c678c4d17a7))
* **mcpx:** refuse createMcpxClient without a known scope ([#274](https://github.com/abinnovision/payloadcms-commons/issues/274)) ([9c346e5](https://github.com/abinnovision/payloadcms-commons/commit/9c346e5108b27fc4b7b03d2fa59c99c78fe1dda7))
* **mcpx:** register the consent view regardless of oauth ([#248](https://github.com/abinnovision/payloadcms-commons/issues/248)) ([0ea8948](https://github.com/abinnovision/payloadcms-commons/commit/0ea89480bc449aa442b2bae6690f2defc1a120d8))
* **mcpx:** report the installed package version in listCapabilities ([#271](https://github.com/abinnovision/payloadcms-commons/issues/271)) ([cb2e264](https://github.com/abinnovision/payloadcms-commons/commit/cb2e264ff556ad558066de42280889b7b490b6aa))


### Code Refactoring

* **mcpx:** trim the public API surface and add mcpxSettingsOf ([#265](https://github.com/abinnovision/payloadcms-commons/issues/265)) ([4bc832d](https://github.com/abinnovision/payloadcms-commons/commit/4bc832d37466957e0ddd1af1e8b209342bb49c9c))

## [2.1.0](https://github.com/abinnovision/payloadcms-commons/compare/payloadcms-mcpx-v2.0.0...payloadcms-mcpx-v2.1.0) (2026-10-09)


### Features

* **mcpx:** expose payload folders read-only by default ([#129](https://github.com/abinnovision/payloadcms-commons/issues/129)) ([1b2dd55](https://github.com/abinnovision/payloadcms-commons/commit/1b2dd55305fb84991f9a585006a3a33687bb22a7))
* **mcpx:** rename grants to leases and share the expiry check ([#127](https://github.com/abinnovision/payloadcms-commons/issues/127)) ([7170bd5](https://github.com/abinnovision/payloadcms-commons/commit/7170bd5d592226c6bb7f356fb17ec1b19a59e608))

## [2.0.0](https://github.com/abinnovision/payloadcms-commons/compare/payloadcms-mcpx-v1.0.0...payloadcms-mcpx-v2.0.0) (2026-10-08)


### ⚠ BREAKING CHANGES

* **mcpx:** align helpers and simplify the plugin internals ([#118](https://github.com/abinnovision/payloadcms-commons/issues/118))
* **mcpx:** refine the capability matrix into access levels ([#108](https://github.com/abinnovision/payloadcms-commons/issues/108))
* **mcpx:** expose version history wherever read is granted ([#89](https://github.com/abinnovision/payloadcms-commons/issues/89))
* **mcpx:** clean up, harden and simplify the plugin for 2.0 ([#83](https://github.com/abinnovision/payloadcms-commons/issues/83))

### Features

* **mcpx:** add deleteDocument with approval in the admin panel ([#107](https://github.com/abinnovision/payloadcms-commons/issues/107)) ([87ffa2b](https://github.com/abinnovision/payloadcms-commons/commit/87ffa2bae203dfd4e869f7c067f016691062f051))
* **mcpx:** add duplicateDocument tool ([#111](https://github.com/abinnovision/payloadcms-commons/issues/111)) ([b4b4b1c](https://github.com/abinnovision/payloadcms-commons/commit/b4b4b1c27d73ed1a472a8319e3d394525d141219))
* **mcpx:** add key expiry and per-locale validation and publishing ([#92](https://github.com/abinnovision/payloadcms-commons/issues/92)) ([c926352](https://github.com/abinnovision/payloadcms-commons/commit/c926352a10ed910f5c76a62ea20a739fd50a7504))
* **mcpx:** clean up, harden and simplify the plugin for 2.0 ([#83](https://github.com/abinnovision/payloadcms-commons/issues/83)) ([7d29edf](https://github.com/abinnovision/payloadcms-commons/commit/7d29edf9bcacf8bba85d8525274530c8416a5cce))
* **mcpx:** expose diagnostics for bug reports ([#94](https://github.com/abinnovision/payloadcms-commons/issues/94)) ([6d171a1](https://github.com/abinnovision/payloadcms-commons/commit/6d171a18a54cef013ea051fb8e4b798860d8fb90))
* **mcpx:** expose version history and diffs ([#82](https://github.com/abinnovision/payloadcms-commons/issues/82)) ([44c2eb5](https://github.com/abinnovision/payloadcms-commons/commit/44c2eb5b75a2387b6797b320632052289ddeffb9))
* **mcpx:** expose version history wherever read is granted ([#89](https://github.com/abinnovision/payloadcms-commons/issues/89)) ([281f6b0](https://github.com/abinnovision/payloadcms-commons/commit/281f6b01ce82b69c41d69bbd0b820cd2d589c656))
* **mcpx:** link written documents to the admin panel and preview ([#109](https://github.com/abinnovision/payloadcms-commons/issues/109)) ([3b9393d](https://github.com/abinnovision/payloadcms-commons/commit/3b9393d0cbec6eb1027bb121e107899dba9bddbf))
* **mcpx:** open the setup guide from a "Connect a client" drawer ([#126](https://github.com/abinnovision/payloadcms-commons/issues/126)) ([35da035](https://github.com/abinnovision/payloadcms-commons/commit/35da03571f8a079311bcca0d842187cb32abdd9f))
* **mcpx:** refine the capability matrix into access levels ([#108](https://github.com/abinnovision/payloadcms-commons/issues/108)) ([2a32a7f](https://github.com/abinnovision/payloadcms-commons/commit/2a32a7fb4517cbecde2dcebaf1026f822cddc6f7))
* **mcpx:** render API key capabilities as a permission matrix ([#67](https://github.com/abinnovision/payloadcms-commons/issues/67)) ([fce9644](https://github.com/abinnovision/payloadcms-commons/commit/fce96445007b7bee1dfa463acfd6a388df151e60))
* **mcpx:** rework the capability matrix layout and delete control ([#112](https://github.com/abinnovision/payloadcms-commons/issues/112)) ([be23744](https://github.com/abinnovision/payloadcms-commons/commit/be23744099b5b2b307c4b8f71af64fca3dcb3e56))
* **mcpx:** upload and download files through single-use grants ([#96](https://github.com/abinnovision/payloadcms-commons/issues/96)) ([761fa66](https://github.com/abinnovision/payloadcms-commons/commit/761fa665949501a7a48eadab3ccaa6e115bca47d))


### Bug Fixes

* **deps:** align @payloadcms/ui with payload 3.89.0 ([#70](https://github.com/abinnovision/payloadcms-commons/issues/70)) ([7f083e3](https://github.com/abinnovision/payloadcms-commons/commit/7f083e3e040ffa99cd66347965c3a492c46e7f12))
* **deps:** bump @modelcontextprotocol/sdk from 1.31.0 to 1.32.0 in the production-dependencies group ([#124](https://github.com/abinnovision/payloadcms-commons/issues/124)) ([9f7eda2](https://github.com/abinnovision/payloadcms-commons/commit/9f7eda2234cf6a57ed11bbb3d5761c26e53ffe6d))
* **deps:** bump the production-dependencies group across 1 directory with 2 updates ([#110](https://github.com/abinnovision/payloadcms-commons/issues/110)) ([cfa968f](https://github.com/abinnovision/payloadcms-commons/commit/cfa968fabbde1851c42851f7ffdcded3eb2cf6df))
* **deps:** bump the production-dependencies group across 1 directory with 6 updates ([#86](https://github.com/abinnovision/payloadcms-commons/issues/86)) ([57d002c](https://github.com/abinnovision/payloadcms-commons/commit/57d002c693b74da431e24c8e789ee2eb5c7e416e))
* **deps:** bump the production-dependencies group with 10 updates ([#68](https://github.com/abinnovision/payloadcms-commons/issues/68)) ([786b528](https://github.com/abinnovision/payloadcms-commons/commit/786b528e7929376c5e6ea570d94d58bb0b4298cc))
* **deps:** bump the production-dependencies group with 2 updates ([#49](https://github.com/abinnovision/payloadcms-commons/issues/49)) ([8f079ec](https://github.com/abinnovision/payloadcms-commons/commit/8f079ecfc3b675318b4501a6b0073d8f3f2f36b5))
* **deps:** keep @payloadcms/ui aligned with the rest of the Payload family ([#61](https://github.com/abinnovision/payloadcms-commons/issues/61)) ([e77c0b9](https://github.com/abinnovision/payloadcms-commons/commit/e77c0b94fcb696e2e9165d76b33945bf98d5a4ba))
* **mcpx:** let hooks fill required fields on file uploads ([#106](https://github.com/abinnovision/payloadcms-commons/issues/106)) ([8421860](https://github.com/abinnovision/payloadcms-commons/commit/84218601bc21fca89dc287988b45c9a7365fb50d))


### Code Refactoring

* **mcpx:** align helpers and simplify the plugin internals ([#118](https://github.com/abinnovision/payloadcms-commons/issues/118)) ([cda6739](https://github.com/abinnovision/payloadcms-commons/commit/cda67391e932bfc033a2f579a5e1e6d1cca50094))

## 1.0.0 (2026-09-03)


### ⚠ BREAKING CHANGES

* **mcpx:** expose upload collections for write ([#23](https://github.com/abinnovision/payloadcms-commons/issues/23))
* **mcpx:** publish versioned collections and globals ([#20](https://github.com/abinnovision/payloadcms-commons/issues/20))

### Features

* **mcpx:** add @abinnovision/payloadcms-mcpx plugin and example app ([#1](https://github.com/abinnovision/payloadcms-commons/issues/1)) ([c8b90c7](https://github.com/abinnovision/payloadcms-commons/commit/c8b90c7ca7b712177cd3a5c633a4994cc1984354))
* **mcpx:** add a client setup guide tab to API keys ([#13](https://github.com/abinnovision/payloadcms-commons/issues/13)) ([ef64c86](https://github.com/abinnovision/payloadcms-commons/commit/ef64c86ab187c662d308c02372b46c9ada20aa7d))
* **mcpx:** address positions inside a rich text field ([#25](https://github.com/abinnovision/payloadcms-commons/issues/25)) ([70efbd0](https://github.com/abinnovision/payloadcms-commons/commit/70efbd0e07ad24f5d70391bb1277bb5c5ecfce8e))
* **mcpx:** define builtin and custom tools through one interface ([#17](https://github.com/abinnovision/payloadcms-commons/issues/17)) ([5ae4265](https://github.com/abinnovision/payloadcms-commons/commit/5ae426572617ba4bd2e0eddf4404ea6bbcf08751))
* **mcpx:** describe and validate Lexical node sub-fields ([#7](https://github.com/abinnovision/payloadcms-commons/issues/7)) ([6b8836a](https://github.com/abinnovision/payloadcms-commons/commit/6b8836a33342929db0232f9b3f2fbe63d87a3645))
* **mcpx:** expose admin descriptions in describeSchema and listCapabilities ([#4](https://github.com/abinnovision/payloadcms-commons/issues/4)) ([f895c22](https://github.com/abinnovision/payloadcms-commons/commit/f895c2237d78c5d9f345c704c6ba00516a6dca82))
* **mcpx:** expose upload collections for write ([#23](https://github.com/abinnovision/payloadcms-commons/issues/23)) ([43fdbc8](https://github.com/abinnovision/payloadcms-commons/commit/43fdbc845ae73940164eaf14e74cd1e301c35f49))
* **mcpx:** publish Lexical node requirements and fix the rich text pointer rule ([#26](https://github.com/abinnovision/payloadcms-commons/issues/26)) ([cba1dcf](https://github.com/abinnovision/payloadcms-commons/commit/cba1dcfe8d20cb93f5f939bfe631b2a62b5d6879))
* **mcpx:** publish versioned collections and globals ([#20](https://github.com/abinnovision/payloadcms-commons/issues/20)) ([31d5aba](https://github.com/abinnovision/payloadcms-commons/commit/31d5aba08c4252b01c8732b6d88e07c106a71653))
* **mcpx:** report field constraints and enforce narrowed node properties ([#9](https://github.com/abinnovision/payloadcms-commons/issues/9)) ([dd5d072](https://github.com/abinnovision/payloadcms-commons/commit/dd5d07262d19bca2f29dae7266d3e9f7637c4e0f))
* **mcpx:** resolve localized admin descriptions to one language ([#10](https://github.com/abinnovision/payloadcms-commons/issues/10)) ([9d948f7](https://github.com/abinnovision/payloadcms-commons/commit/9d948f74b20a2b7b22528d3812e268af3fe8eb8f))
* **mcpx:** support globals across the existing tool surface ([#6](https://github.com/abinnovision/payloadcms-commons/issues/6)) ([2bafa8b](https://github.com/abinnovision/payloadcms-commons/commit/2bafa8b04e9edbdc28d7de7e4ba303a467ee1603))
* **mcpx:** unify path notation on JSON Pointer syntax ([#5](https://github.com/abinnovision/payloadcms-commons/issues/5)) ([89253ba](https://github.com/abinnovision/payloadcms-commons/commit/89253ba2106265bfbc3861fe7a32c599e9d75afc))


### Bug Fixes

* **mcpx:** close patch write-validation gaps and state live writes ([#19](https://github.com/abinnovision/payloadcms-commons/issues/19)) ([1fe0a35](https://github.com/abinnovision/payloadcms-commons/commit/1fe0a3532972bfc1b20d1d0439fca8b3fd98bba6))
* **mcpx:** patchDocument bug fixes ([#3](https://github.com/abinnovision/payloadcms-commons/issues/3)) ([008386e](https://github.com/abinnovision/payloadcms-commons/commit/008386ed60adb3611eb044726c815506acc73361))
* **mcpx:** reject Lexical nodes the admin editor cannot open ([#24](https://github.com/abinnovision/payloadcms-commons/issues/24)) ([985b38e](https://github.com/abinnovision/payloadcms-commons/commit/985b38ed00752a98a4bcdfaf550aafa4ba121065))
* refactor implementation ([#16](https://github.com/abinnovision/payloadcms-commons/issues/16)) ([b0dc266](https://github.com/abinnovision/payloadcms-commons/commit/b0dc26647ef97562c0f567bde81af4c824237f9c))
