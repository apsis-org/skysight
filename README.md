# Skysight

A macOS desktop app for viewing GitHub issues and PRs across multiple owners (users and orgs). Built with Tauri v2, React, and TypeScript.

![Skysight showing open issues for an organization, with a repository sidebar, labels, and update times](.github/assets/screenshot.png)

## Requirements

- Xcode Command Line Tools
- Rust (rustup automatically uses the version in `rust-toolchain.toml`)
- Node.js 24 or later
- pnpm (the version in `packageManager` in `package.json`)
- GitHub CLI (signed in with `gh auth login`)

## Commands

| Task                                       | Command                                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| Install dependencies                       | `pnpm install`                                                                   |
| Develop                                    | `pnpm tauri dev`                                                                 |
| Build the app                              | `pnpm tauri build`                                                               |
| Test (TypeScript)                          | `pnpm test`                                                                      |
| Test (Rust) and generate `src/bindings.ts` | `cargo test --manifest-path src-tauri/Cargo.toml`                                |
| Lint (TypeScript)                          | `pnpm lint`                                                                      |
| Format (TypeScript)                        | `pnpm fmt` / `pnpm fmt:check`                                                    |
| Lint (Rust)                                | `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` |
| Format (Rust)                              | `cargo fmt --manifest-path src-tauri/Cargo.toml`                                 |

The built app is written to `src-tauri/target/release/bundle/macos/Skysight.app`. Copy it to `/Applications` to use it. An app you build yourself doesn't check for updates; rebuild it to get a newer version.

## Configuration

The config file lives at `~/.config/skysight/config.yml`. You usually don't need to edit it by hand: choose repositories and filters from "Repositories" on each tab, and Skysight writes them to this file. Changes made by hand are reloaded automatically when you save.

If the file doesn't exist on first launch, Skysight creates it, importing the `issuesSections` / `prSections` from `~/.config/gh-dash/config.yml` when that file exists. Config files in the older `sections` format are converted automatically.

```yaml
pollIntervalMinutes: 5 # Auto-refresh interval in minutes (5, 10, 15, 20, 30, 45, or 60)
maxItemsPerQuery: 100 # Maximum items fetched per query (1–100)
# ghPath: /opt/homebrew/bin/gh   # Path to gh (defaults to /opt/homebrew/bin/gh, then /usr/local/bin/gh)

owners:
  - owner: novaworks-team # Account or org login
    repos: [studio, api] # Repository names, without the owner
    conditions: [author, reviewRequested]
    repoOrder: [novaworks-team/api, novaworks-team/studio] # Sidebar order (others follow by name)
  - owner: Coralworks-Dev
    allRepos: true # Every repository, including ones added later
    conditions: [all]

hiddenOwners: [hidden-org-example] # Owners with no tab; they are not fetched
```

`conditions` takes any of the following. When several are selected, items matching any of them are shown, and each row is marked with the condition it matched (Author, Assignee, or Reviewer).

| Condition         | Fetches                                                      |
| ----------------- | ------------------------------------------------------------ |
| `all`             | Every open item (other conditions are ignored when selected) |
| `author`          | Items you created                                            |
| `assignee`        | Items assigned to you                                        |
| `reviewRequested` | PRs that request your review                                 |

## Keyboard shortcuts

| Key                  | Action                                                                   |
| -------------------- | ------------------------------------------------------------------------ |
| `j` / `k` (or ↓ / ↑) | Move between rows                                                        |
| `Enter` / `o`        | Open the selected row on GitHub                                          |
| `i` / `p`            | Switch to Issues / PRs                                                   |
| `Tab` / `Shift+Tab`  | Move to the tab (account or org) on the right / left                     |
| `←` (list row)       | Move to the sidebar                                                      |
| `→` (sidebar)        | Return to the list                                                       |
| `↑` / `↓` (sidebar)  | Move between repositories to filter. `↑` at the top moves to the tab bar |
| `←` / `→` (tab bar)  | Switch tabs. `↓` returns to the sidebar                                  |
| `r`                  | Refresh the current section                                              |
| `/`                  | Filter by title (`Esc` to close)                                         |
| `c` / `⌘+Backspace`  | Clear the filter (`c` in the list, `⌘+Backspace` in the filter field)    |
| `Esc`                | Clear the filter (in full screen, exiting full screen takes priority)    |
| `?`                  | Show keyboard shortcuts (also via "KEYS ?" in the status bar)            |
| `1`–`9`              | Filter by number (opens the filter field with `#digits`)                 |

## Contributing

Bug reports and feature requests are welcome through [issues](https://github.com/apsis-org/skysight/issues). Pull requests are welcome too; for larger changes, please open an issue first to discuss the approach. Before submitting, make sure the test, lint, and format commands above pass.

To report a security vulnerability, see [SECURITY.md](SECURITY.md).

## License

The source code is licensed under the [MIT License](LICENSE).

The Skysight name and logo, including the icons in `src-tauri/icons/` and `public/`, are not covered by the MIT License. Please don't use them as the name or icon of modified or redistributed versions without permission.
