# Project Git Dashboard

A Git overview for VS Code workspaces containing multiple repositories.

## Features

- Repository columns that adapt to the window width, each scrolling on its own.
- Separate **Staged** and **Changes** sections.
- Sort by name or number of changes, hide clean repositories, filter by file status.
- Buttons for the Source Control view and a terminal in each repository.
- Keyboard: `/` focuses the filter, `Esc` clears filters, arrow keys move between files.
- Marks a deleted upstream branch as **Upstream gone**.
- Detects repositories through the built-in VS Code Git extension.
- Shows the current branch and upstream tracking branch.
- Shows ahead / behind commit counts when an upstream is configured.
- Color-coded file states: **M** modified, **A** added, **D** deleted, **U** untracked, **R** renamed, **C** conflict.
- Click a changed file to open its diff.
- Updates on VS Code Git events, with a fallback refresh (30 seconds by default) and a manual button. Paused while the panel is hidden.
- Stage, unstage, commit and push (or publish) from each column. Push always asks first. Turn off `projectGitDashboard.enableGitActions` for read-only use.
- **Fetch all**, **Push all** (one confirmation with the list) and per-repository **Pull**, fast-forward only.
- Click the branch name to switch branches.
- Lists unpushed commits. Clean repositories are shown as short cards.
- It never discards changes.
- Collapse repositories and folders, pin repositories, see the last commit.
- Activity Bar badge with the number of changes.

## Requirements

- VS Code 1.85 or newer.
- The built-in **Git** extension enabled.
- Git installed and available to VS Code on `PATH` (or configured with the `git.path` setting).
- Open the parent project folder in VS Code so the built-in Git extension can discover its nested repositories.

## Open the dashboard

Click the Project Git Dashboard icon  in the Activity Bar, then **Open Dashboard** in the sidebar. The dashboard opens in the main editor. Alternatively:

1. Open the parent folder containing your repositories (for example, `Projekt 1`).
2. Open the Command Palette with `Cmd+Shift+P` on macOS or `Ctrl+Shift+P` on Windows/Linux.
3. Run **Project Git Dashboard: Open**.

## Settings

- `projectGitDashboard.refreshIntervalSeconds`: automatic refresh interval in seconds (5–300, default 30).

## Diff behavior

- **Staged**: `HEAD` against the index.
- **Changes**: the index against the real working-tree file, which you can edit in the diff.
- Conflicted files open directly, so VS Code can offer its merge tools.

## Notes

- The dashboard reads all repositories exposed by the VS Code built-in Git extension in the current workspace.
- Ahead / behind values are shown only when the current branch has an upstream tracking branch.
- Git write operations go through the VS Code Git API, only when you click them.

### 0.6.7

- **Equal widths** button.
- Hide a column with the eye icon; bring it back from the bar under the toolbar.

### 0.6.6

- Drag column headers to arrange repositories in your own order.

### 0.6.5

- Drag the right edge of a column to set its width (double-click resets).
- Long commit messages wrap instead of being cut off.

### 0.6.4

- Every column has a full-height separator, also for clean or collapsed repositories.

### 0.6.3

- **Compact** switch with smaller rows for long change lists.

### 0.6.2

- Change counts match Source Control: a file that is both staged and modified counts twice.

### 0.6.1

- Fixed: dark form controls in light themes.
- Added integration tests for the extension.

### 0.6.0

- Fetch all, Pull (fast-forward only), Push all, branch switching.
- Unpushed commit list and compact clean repositories.

### 0.5.2

- Columns fill the whole width; no empty column when there are few repositories.

### 0.5.1

- Lower rows start smaller and can be resized by dragging their top edge (double-click shrinks or restores).

### 0.5.0

- Collapsing, pinning, Activity Bar badge, last commit.
- Stage, unstage, commit and push.
- View settings are now kept after the dashboard is closed.

### 0.4.0

- Fixed: deleted upstream shown as in sync; nested repository shown as an empty row; `git.path` given as a list.
- Disabled in untrusted workspaces.
- Event-based refresh, limited parallel Git processes.
- Staged/unstaged split, sorting, filters, keyboard navigation, repository buttons.

### 0.3.1

Fixed the Activity Bar container ID to comply with VS Code validation (letters, digits, hyphens and underscores only).
