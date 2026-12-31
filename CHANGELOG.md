# Changelog

## [1.5.0](https://github.com/apsis-org/skysight/compare/v1.4.1...v1.5.0) (2026-12-31)


### Features

* Edit the body of issues and PRs in the details ([4c0e2be](https://github.com/apsis-org/skysight/commit/4c0e2beb94339d75d26c8816137ccebfcd4ef576))
* Open the cell editor right away and step through rows with Next ([52a4043](https://github.com/apsis-org/skysight/commit/52a404360380ebba3b7a0cefb1116a17f4f6b640))
* Show a created issue in the list right away ([a9f2f11](https://github.com/apsis-org/skysight/commit/a9f2f1137360d775eb2e50453975e8ef5319401e))


### Bug Fixes

* Avoid false conflicts and accidental overwrites when saving a body ([a8466a3](https://github.com/apsis-org/skysight/commit/a8466a393178f5ec77e82c3d2cb37c048f3ea062))
* Close the cell editor when a row is Control+clicked ([a0335b9](https://github.com/apsis-org/skysight/commit/a0335b9f66bfe011d603f1f87b63839679053d30))
* Explain refused changes and keep errors of failed edits ([4e18849](https://github.com/apsis-org/skysight/commit/4e188491b7b34994cdd3b820571aee2fa14a7387))
* Keep created issues in the list in step with later changes ([8a3863f](https://github.com/apsis-org/skysight/commit/8a3863ff5888828f3c0a6a4921829666117c702b))
* Keep the selected tab in view when tabs are added before it ([12ba0e1](https://github.com/apsis-org/skysight/commit/12ba0e1d60d6b333c80d7e12a9521a2a4581a30b))
* Read saved per-tab settings regardless of the owner's case ([f2fcd05](https://github.com/apsis-org/skysight/commit/f2fcd05ae99aa2d71b824960c45d950b5fdfa6df))
* Restore the last selected tab and Issues / PRs after a reload ([633e092](https://github.com/apsis-org/skysight/commit/633e0927b5a5976e5efc66f631826e91e8a58f35))

## [1.4.1](https://github.com/apsis-org/skysight/compare/v1.4.0...v1.4.1) (2026-12-31)


### Bug Fixes

* Always open the new version when restarting to update ([8fb79d7](https://github.com/apsis-org/skysight/commit/8fb79d7285cd81dad21f69463a17b4bc516a5596))
* Keep a single Dock icon after restarting to update ([3fb39d5](https://github.com/apsis-org/skysight/commit/3fb39d52feafed79517606c9e80982a35b5989bf))

## [1.4.0](https://github.com/apsis-org/skysight/compare/v1.3.0...v1.4.0) (2026-12-30)


### Features

* Add commenting, closing and reopening for issues ([52ca14f](https://github.com/apsis-org/skysight/commit/52ca14f6ae5083a8fc7e0d57b4303d3bb7f3ab98))
* Add Markdown preview for new issues and PR comments ([61c3a02](https://github.com/apsis-org/skysight/commit/61c3a02be1646bdb410e73c6bbe30a1790c40224))
* Comment on, merge, close, and reopen PRs from the details panel ([b8c7a1e](https://github.com/apsis-org/skysight/commit/b8c7a1e50b7604641c31eb11538cd8c8b3300bf8))
* Continue and indent lists in the Markdown field ([47d27b1](https://github.com/apsis-org/skysight/commit/47d27b17664bc88db18edabc9630d41fd454d75f))
* Create issues from the app ([024af1e](https://github.com/apsis-org/skysight/commit/024af1e5a8d3bb0e09232af170acdb2e87a0af51))
* Search repositories when creating an issue ([d55a7d5](https://github.com/apsis-org/skysight/commit/d55a7d5c6cc93c51d94c8c26f2cb823ce86c6de0))


### Bug Fixes

* Allow retrying when repositories fail to load ([02d65a4](https://github.com/apsis-org/skysight/commit/02d65a4caab121b04829308a0033553d032295db))
* Ask before closing a PR and restyle the action buttons ([9e99c5e](https://github.com/apsis-org/skysight/commit/9e99c5e8fc5aaca515e322e43ecdf49a14873079))
* Clear the chosen duplicate once the issue is closed ([dc1759f](https://github.com/apsis-org/skysight/commit/dc1759f067cf25d35037ec703dca13f888387027))
* Close only the choices with Escape after a mouse selection ([b322b28](https://github.com/apsis-org/skysight/commit/b322b28e4a1933170bb8845aa0d04a6ded0e55e4))
* Finish creating issues on quit and refine the search for new ones ([1842605](https://github.com/apsis-org/skysight/commit/18426052b73e8ce22437513d942874187a557846))
* Handle IME Enter and WebKit clicks in the duplicate issue search ([34d36a1](https://github.com/apsis-org/skysight/commit/34d36a12ef5c5b3a9fa5849057a7927981d16b4d))
* Keep focus and height when switching the Markdown preview ([48cf024](https://github.com/apsis-org/skysight/commit/48cf0244b00d4433249b1238eec75a8a0ca5d746))
* Keep the PR panel's state and merge confirmation up to date ([3c77152](https://github.com/apsis-org/skysight/commit/3c7715272ffe79ef1aa668508649ce782b349884))
* Make the new issue dialog respond to one click without shifting ([42268d2](https://github.com/apsis-org/skysight/commit/42268d231bdb6bfcb8000003746af600569afbc7))
* Read the PR again when it leaves the list ([1e1dc9e](https://github.com/apsis-org/skysight/commit/1e1dc9ee7af74bf823814ca11be90b51e8e1eb51))
* Show posted comments right away and keep lists in sync ([e9297c3](https://github.com/apsis-org/skysight/commit/e9297c39392303e3101157c2ddef19ffaae28a0f))
* Tell users to try again when choices fail to load offline ([24b069c](https://github.com/apsis-org/skysight/commit/24b069c12cd77c29752449f57d622624ba49d471))

## [1.3.0](https://github.com/apsis-org/skysight/compare/v1.2.0...v1.3.0) (2026-12-20)


### Features

* Name new views after the checked Show options by default ([fdc240b](https://github.com/apsis-org/skysight/commit/fdc240beda992e7d5cf89011330cdf30e8fa09a9))
* Pin repositories to the top of the sidebar ([ec20db9](https://github.com/apsis-org/skysight/commit/ec20db9c9d388283c6ecd6870012aa877124d7c9))
* Show checked values in the list before the cell editor closes ([83529ca](https://github.com/apsis-org/skysight/commit/83529ca4598b03d5c32a262db979dcd9024d86d8))

## [1.2.0](https://github.com/apsis-org/skysight/compare/v1.1.0...v1.2.0) (2026-12-20)


### Features

* Add Repository column to the list with sorting ([e5c0402](https://github.com/apsis-org/skysight/commit/e5c04029fd5aa09c5468bd0917e2cb99394ec440))
* Change labels, assignees, and projects from the list ([960bb49](https://github.com/apsis-org/skysight/commit/960bb4995ef05934e143bd5ac3ee92c91452c521))
* Open each tab with the last selected repository ([2ebba81](https://github.com/apsis-org/skysight/commit/2ebba81bdbb839974107ffa5ed38ae68698ae643))
* Save filter conditions as named views ([7e2f6e3](https://github.com/apsis-org/skysight/commit/7e2f6e3132e244b85770ba1bcee67be4d551f731))
* Show API usage as a percentage in the status bar ([3bcbeb5](https://github.com/apsis-org/skysight/commit/3bcbeb59e2c6d8f194ea5dc9997040ea7e9ead79))


### Bug Fixes

* Return focus to the row when closing the cell editor by clicking outside ([6fb3c74](https://github.com/apsis-org/skysight/commit/6fb3c740b3e15cbfa7f38246c1ee7432e1cab0ff))

## [1.1.0](https://github.com/apsis-org/skysight/compare/v1.0.0...v1.1.0) (2026-12-12)


### Features

* Update purchased copies of the app automatically ([fcd2b6a](https://github.com/apsis-org/skysight/commit/fcd2b6ac1ffcadf7902eaba2ade5b4e04542f78b))


### Bug Fixes

* Show PR reviews and inline review threads in the detail panel ([b75d4fa](https://github.com/apsis-org/skysight/commit/b75d4fac4f899bd8a1b45954f1117d3c1d4d11eb))

## [1.0.0](https://github.com/apsis-org/skysight/compare/v0.1.0...v1.0.0) (2026-12-05)


### Miscellaneous Chores

* release 1.0.0 ([ed2bbd0](https://github.com/apsis-org/skysight/commit/ed2bbd0fc1d76bd6792e2039b9ebe819c5a12383))

## 0.1.0 (2026-12-05)


### Features

* Add React frontend ([b98bc09](https://github.com/apsis-org/skysight/commit/b98bc09e5c7f34e50002ed6f35208bb82869eb56))
* Add Tauri backend for GitHub polling and caching ([d11fdd5](https://github.com/apsis-org/skysight/commit/d11fdd57afa101739bf2e07f99833eb51aa41eca))
