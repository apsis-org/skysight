# Skysight

A macOS desktop app for viewing, sorting, and acting on GitHub issues and PRs across multiple owners (users and orgs). Built with Tauri v2, React, and TypeScript.

![Skysight showing open issues for an organization, with a repository sidebar, labels, and update times](.github/assets/screenshot.png)

## Requirements

- Xcode Command Line Tools
- Rust (rustup automatically uses the version in `rust-toolchain.toml`)
- Node.js 24 or later
- pnpm (the version in `packageManager` in `package.json`)
- GitHub CLI (signed in with `gh auth login`). To change projects from the list or add new issues to them, also run `gh auth refresh -s project`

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

The config file lives at `~/.config/skysight/config.yml`. You usually don't need to edit it by hand: create and edit views in the app, and Skysight writes them to this file. Changes made by hand are reloaded automatically when you save.

If the file doesn't exist on first launch, Skysight creates it, importing the `issuesSections` / `prSections` from `~/.config/gh-dash/config.yml` when that file exists. Config files from earlier versions are converted automatically: the repositories and conditions you had chosen become the first view of each tab. Earlier versions of Skysight can't read the converted file.

```yaml
pollIntervalMinutes: 5 # Auto-refresh interval in minutes (5, 10, 15, 20, 30, 45, or 60)
# ghPath: /opt/homebrew/bin/gh   # Path to gh (defaults to /opt/homebrew/bin/gh, then /usr/local/bin/gh)

owners:
  - owner: novaworks-team # Account or org login
    issues: # Views shown under Issues
      - name: Assigned bugs
        allRepos: true # Every repository, including ones added later
        conditions: [assignee]
        labels: [bug]
    prs: # Views shown under PRs
      - name: Created by me
        repos: [studio, api] # Repository names, without the owner
        conditions: [author]
      - name: To review
        repos: [studio, api]
        conditions: [reviewRequested]
    repoOrder: [novaworks-team/api, novaworks-team/studio] # Sidebar order (after pinned repositories; others follow by name)

hiddenOwners: [hidden-org-example] # Owners with no tab; they are not fetched
```

`conditions` takes any of the following. When several are selected, items matching any of them are shown, and each row is marked with the condition it matched (Author, Assignee, or Reviewer).

| Condition         | Fetches                                                      |
| ----------------- | ------------------------------------------------------------ |
| `all`             | Every open item (other conditions are ignored when selected) |
| `author`          | Items you created                                            |
| `assignee`        | Items assigned to you                                        |
| `reviewRequested` | PRs that request your review (`prs` only)                    |

A view can be narrowed down further with these optional fields. An item must match every field you set, with any one of its values. Upper and lower case are treated the same.

| Field                     | Matches                                            |
| ------------------------- | -------------------------------------------------- |
| `labels`                  | Label names                                        |
| `authors`, `assignees`    | Logins                                             |
| `reviewers` (`prs` only)  | Logins or team names                               |
| `projects` (issues only)  | Project names                                      |
| `noProject` (issues only) | `true` to also match issues that are in no project |

## Views and API usage

Each tab has its own views for issues and for PRs. Click a view to switch to it, click the one being shown to edit or delete it, and click `+` to add one.

API usage depends on the number of different searches, not on the number of views: views with the same repositories and conditions share one search, and the fields that narrow a view down are applied inside the app. Every 100 results cost 4 points for issues and 6 points for PRs, out of GitHub's limit of 5,000 points per hour. A search returns at most 1,000 results, the most recently updated first; Skysight tells you when a view may be missing older ones.

## Pinning repositories

To keep a repository at the top of the sidebar, hover over it and click the pin to the left of its name, or press `Shift+P` while it is selected in the sidebar. Do the same again to unpin it. Pinned repositories are listed in the order you pinned them, ahead of those in `repoOrder`.

Pins are kept separately for each tab and are stored in the app, not in the config file. A pinned repository with no items to show is hidden like any other, and returns to the top when it has some again.

## Changing labels, assignees, and projects

Click a cell in the Labels, Assignees, or Project column to change it. Values you check or uncheck show in the list right away. Click outside the popup or press `Esc` to close it: the changes are sent to GitHub only then, and **Undo** is offered for about 10 seconds. Cells you don't have permission to change open the details, like the rest of the row.

- **Next** at the bottom of the popup sends the changes and opens the same column of the next row. It goes through the rows in the order they had when you opened the first popup, skipping those you can't change.
- While the popup is open, clicking a row only closes it. Clicking another cell you can change opens that one instead, and **Undo** works without closing the popup.
- Skysight remembers what can be chosen until you quit, so the popup opens right away from the second time on. The latest values are still read from GitHub each time, and changes are sent only after that. If they can't be read, your changes are taken back and an error is shown.
- If you quit while the popup is open, or before the latest values have been read after closing it, its changes are not sent.
- Changing projects needs the `project` scope, which `gh auth login` doesn't grant by default. If Skysight says that it is missing, run `gh auth refresh -s project` in a terminal and try again; there is no need to restart the app.
- Only projects of the repository's owner that you can change are offered. Archived items and closed projects can't be changed from the list.
- Removing an issue from a project discards its Status and other fields in that project, so Skysight sends the removal only after Undo disappears, when you make another change, or when you quit.
- An item that no longer matches the view or the filters after a change disappears from the list when the popup closes.

## Creating issues

Click **New issue** above the list of issues, or press `n`. Only the repository and the title are required; you can also set the body (Markdown), labels, assignees, and projects. The repository is filled in when one is selected in the sidebar.

- Repositories where you can't create issues, including archived ones, are not offered.
- Labels and assignees need the Triage role or higher in the repository. Projects need the `project` scope, as described above.
- Pressing `Enter` in a list item of the body starts the next item, and in an empty item goes back a level or ends the list. `Tab` and `Shift+Tab` move an item a level deeper or back; outside lists they move between the fields. This also works in comments.
- **Preview** above the body shows it as it will look on GitHub. GitHub renders it, so this needs a connection. References like `#123` become links once a repository is chosen.
- Issue templates are not loaded. To use one, follow the link to GitHub's own form in the dialog.
- If the connection is lost or GitHub fails while the issue is being created, Skysight can't tell whether it was created. It says so and keeps what you entered; check GitHub before trying again.
- If the issue was created but could not be added to a project, the dialog shows the issue and the reason. Add it to the project from the list or on GitHub.
- A new issue appears in the list right away, without waiting for GitHub's search to find it, but only if it matches the view and the filters.

## Commenting, editing descriptions, closing, and merging

Select an issue or a PR to open its details. From there you can comment on it, edit its description, close it, or reopen it, and merge PRs. Actions you don't have permission for are not shown.

- **Close issue**, **Close PR**, and **Merge** ask for confirmation. **Reopen** takes effect right away.
- When closing an issue, choose the reason: Completed, Not planned, or Duplicate. For a duplicate, also choose the original issue, open or closed, by searching for whole words of its title or for its number. Only issues in the same repository are offered; use GitHub for one in another repository.
- When merging, you can choose among the methods the repository allows.
- When a PR can't be merged (conflicts, a draft, missing reviews, and so on), the button is disabled and the reason is shown. If only checks that aren't required are failing or running, you are warned but can still merge.
- If commits were pushed after the PR was shown, it is not merged. Skysight tells you about them, and you can merge once you confirm that you reviewed them.
- Merging with administrator rights against the repository's rules is not offered. PRs that go through a merge queue have to be added to it on GitHub. Whether the branch is deleted afterwards is up to the repository's settings.
- **Preview** above the comment field shows the comment as it will look on GitHub, as when creating an issue. `⌘+Enter` sends it from there too.
- A comment you are writing is kept while you look at other items, but not after you quit.
- If the connection is lost while a comment is being sent, Skysight can't tell whether it was posted. It says so, keeps what you wrote, and doesn't send it again by itself.
- **Edit** above the description lets you change its Markdown, with the same **Preview**. Save with **Save** or `⌘+Enter`. **Cancel** asks before discarding changes. Titles and posted comments can only be edited on GitHub.
- A description you are editing is kept in the same way as a comment. `Esc` only leaves the field.
- If the description was changed on GitHub after you started editing it, yours is not saved. Skysight shows the one on GitHub, and you can overwrite it or cancel. A change made at the very moment you save can't be noticed.
- If the connection is lost while a description is being saved, Skysight reads it again to tell whether it was saved. What you wrote is kept if it wasn't, or if that can't be told.
- If the connection is lost while closing, reopening, or merging, Skysight reads the state again to tell whether it was done.
- What you merged or closed stays open in the details until you select another row. GitHub's search takes a while to catch up, so the list follows within about a minute.

## Keyboard shortcuts

| Key                           | Action                                                                   |
| ----------------------------- | ------------------------------------------------------------------------ |
| `j` / `k` (or ↓ / ↑)          | Move between rows                                                        |
| `Enter` / `o`                 | Open the selected row on GitHub                                          |
| `i` / `p`                     | Switch to Issues / PRs                                                   |
| `Tab` / `Shift+Tab`           | Move to the tab (account or org) on the right / left                     |
| `Tab` / `Shift+Tab` (details) | Move between the buttons and fields                                      |
| `Enter` (button in details)   | Press the button                                                         |
| `⌘+Enter` (details)           | Send the comment, or save the description                                |
| `Esc` (details)               | Cancel merging or closing, leave a field, or close the details           |
| `←` (list row)                | Move to the sidebar                                                      |
| `→` (sidebar)                 | Return to the list                                                       |
| `↑` / `↓` (sidebar)           | Move between repositories to filter. `↑` at the top moves to the tab bar |
| `Shift+P` (sidebar)           | Pin or unpin the selected repository                                     |
| `←` / `→` (tab bar)           | Switch tabs. `↓` returns to the sidebar                                  |
| `r`                           | Refresh the current section                                              |
| `n`                           | Create an issue (in Issues)                                              |
| `/`                           | Filter by title (`Esc` to close)                                         |
| `c` / `⌘+Backspace`           | Clear the filter (`c` in the list, `⌘+Backspace` in the filter field)    |
| `Esc`                         | Clear the filter (in full screen, exiting full screen takes priority)    |
| `?`                           | Show keyboard shortcuts (also via "KEYS ?" in the status bar)            |
| `1`–`9`                       | Filter by number (opens the filter field with `#digits`)                 |

## Contributing

Bug reports and feature requests are welcome through [issues](https://github.com/apsis-org/skysight/issues). Pull requests are welcome too; for larger changes, please open an issue first to discuss the approach. Before submitting, make sure the test, lint, and format commands above pass.

To report a security vulnerability, see [SECURITY.md](SECURITY.md).

## License

The source code is licensed under the [MIT License](LICENSE).

The Skysight name and logo, including the icons in `src-tauri/icons/` and `public/`, are not covered by the MIT License. Please don't use them as the name or icon of modified or redistributed versions without permission.
