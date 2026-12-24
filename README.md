# Project Git Dashboard

A VS Code extension for folders with several Git repositories. It shows them side by side, so you can see what changed where.

You can stage, commit, push, pull (fast-forward only), fetch and switch branches from the dashboard.

## Install

You need Node.js and Git.

```sh
sh build-vsix.sh
code --install-extension ../project-git-dashboard-*.vsix
```

If there are older builds next to the project folder, install the newest one by its full name.

Then open the parent folder of your repositories and click the dashboard icon in the Activity Bar.

## Tests

```sh
node --test test/*.test.js
```

More details are in [extension/README.md](extension/README.md).
