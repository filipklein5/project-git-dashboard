const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { emptyCounts, parseStatus, mapLimit } = require('./lib/git-status');

const execFileAsync = promisify(execFile);
const DIFF_SCHEME = 'project-git-dashboard-diff';
const MAX_PARALLEL_STATUS = 5;
const CHANGE_DEBOUNCE_MS = 300;

let gitApi;
let dashboardPanel;
let refreshTimer;
let refreshInProgress = false;
let refreshQueued = false;
let changeTimer;
let gitListeners = [];
let extensionContext;
const PREFS_KEY = 'projectGitDashboard.prefs';
let latestRepositories = [];

function activate(context) {
  extensionContext = context;
  const openCommand = vscode.commands.registerCommand('projectGitDashboard.open', async () => {
    await openDashboard(context);
  });
  context.subscriptions.push(openCommand);

  // Native Activity Bar container. An empty tree displays the welcome action.
  // Keep the four-column dashboard in the editor, not in the narrow sidebar.
  const launcher = vscode.window.createTreeView('projectGitDashboard.launcher', {
    treeDataProvider: { getTreeItem: element => element, getChildren: () => [] }
  });
  context.subscriptions.push(launcher);
  watchBadge(context, launcher).catch((error) => console.error('[Project Git Dashboard] Badge unavailable:', error));

  const refreshCommand = vscode.commands.registerCommand('projectGitDashboard.refresh', async () => {
    await refreshDashboard();
  });
  context.subscriptions.push(refreshCommand);

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('projectGitDashboard') && dashboardPanel) {
      startAutoRefresh();
      refreshDashboard();
    }
  }));

  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
    provideTextDocumentContent: provideDiffContent
  }));

  context.subscriptions.push({
    dispose: () => {
      stopWatching();
      if (dashboardPanel) dashboardPanel.dispose();
    }
  });
}

// The Activity Bar badge works with the dashboard closed. It only reads the state
// VS Code Git already holds, so it starts no extra Git processes.
async function watchBadge(context, view) {
  const api = await getGitApi();
  const listeners = new Map();
  const update = () => {
    let total = 0;
    for (const { state } of api.repositories) {
      const changes = [state.indexChanges, state.workingTreeChanges, state.mergeChanges, state.untrackedChanges];
      total += new Set(changes.flatMap((list) => (list || []).map((change) => change.uri.fsPath))).size;
    }
    view.badge = total ? { value: total, tooltip: `${total} changed files` } : undefined;
  };
  const watch = (repository) => {
    listeners.set(repository.rootUri.toString(), repository.state.onDidChange(update));
    update();
  };
  api.repositories.forEach(watch);
  context.subscriptions.push(
    api.onDidOpenRepository(watch),
    api.onDidCloseRepository((repository) => {
      const key = repository.rootUri.toString();
      if (listeners.has(key)) listeners.get(key).dispose();
      listeners.delete(key);
      update();
    }),
    { dispose: () => listeners.forEach((listener) => listener.dispose()) }
  );
}

async function getGitApi() {
  if (gitApi) return gitApi;
  const extension = vscode.extensions.getExtension('vscode.git');
  if (!extension) {
    throw new Error('VS Code built-in Git extension was not found. Make sure the Git extension is enabled.');
  }
  const exports = extension.isActive ? extension.exports : await extension.activate();
  if (!exports || typeof exports.getAPI !== 'function') {
    throw new Error('Could not access the VS Code Git API.');
  }
  gitApi = exports.getAPI(1);
  return gitApi;
}

async function openDashboard(context) {
  if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
    vscode.window.showWarningMessage('Open the parent project folder in VS Code first.');
    return;
  }

  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
    await refreshDashboard();
    return;
  }

  dashboardPanel = vscode.window.createWebviewPanel(
    'projectGitDashboard',
    'Project Git Dashboard',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: []
    }
  );

  dashboardPanel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'icon.svg');
  dashboardPanel.webview.html = getWebviewHtml(dashboardPanel.webview);

  dashboardPanel.webview.onDidReceiveMessage(async (message) => {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready' || message.type === 'refresh') {
      await refreshDashboard();
    } else if (message.type === 'openDiff') {
      await openFileDiff(message.repoRoot, message.filePath, message.group);
    } else if (message.type === 'openTerminal' || message.type === 'openScm') {
      await openRepositoryTool(message.type, message.repoRoot);
    } else if (message.type === 'savePrefs') {
      // workspaceState survives closing the panel; webview state does not.
      await extensionContext.workspaceState.update(PREFS_KEY, message.prefs);
    } else if (message.type === 'fetchAll' || message.type === 'pushAll') {
      await runBulkAction(message.type);
    } else if (['stage', 'unstage', 'commit', 'push', 'pull', 'checkout'].includes(message.type)) {
      await runGitAction(message);
    }
  });

  // Nothing is refreshed while the panel is hidden, so catch up when it returns.
  dashboardPanel.onDidChangeViewState((event) => {
    if (event.webviewPanel.visible) refreshDashboard();
  });

  dashboardPanel.onDidDispose(() => {
    dashboardPanel = undefined;
    stopWatching();
  });

  try {
    await watchRepositories();
  } catch (error) {
    console.error('[Project Git Dashboard] Could not watch repositories:', error);
  }
  await refreshDashboard();
  startAutoRefresh();
}

async function watchRepositories() {
  const api = await getGitApi();
  const watched = new Map();
  const watch = (repository) => {
    const key = repository.rootUri.toString();
    if (!watched.has(key)) watched.set(key, repository.state.onDidChange(scheduleRefresh));
  };
  api.repositories.forEach(watch);
  gitListeners = [
    api.onDidOpenRepository((repository) => { watch(repository); scheduleRefresh(); }),
    api.onDidCloseRepository((repository) => {
      const key = repository.rootUri.toString();
      if (watched.has(key)) watched.get(key).dispose();
      watched.delete(key);
      scheduleRefresh();
    }),
    { dispose: () => { watched.forEach((listener) => listener.dispose()); watched.clear(); } }
  ];
}

function scheduleRefresh() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(refreshDashboard, CHANGE_DEBOUNCE_MS);
}

function stopWatching() {
  clearInterval(refreshTimer);
  clearTimeout(changeTimer);
  refreshTimer = undefined;
  gitListeners.forEach((listener) => listener.dispose());
  gitListeners = [];
}

async function refreshDashboard() {
  if (!dashboardPanel || !dashboardPanel.visible) return;
  if (refreshInProgress) {
    refreshQueued = true;
    return;
  }

  refreshInProgress = true;
  try {
    const api = await getGitApi();
    const repositories = api.repositories || [];
    const data = await mapLimit(repositories, MAX_PARALLEL_STATUS, async (repository) => {
      const root = repository.rootUri.fsPath;
      try {
        const [status, lastCommit] = await Promise.all([
          readRepositoryStatus(api.git.path, root),
          readLastCommit(api.git.path, root)
        ]);
        const unpushed = await readUnpushed(api.git.path, root, status);
        const head = repository.state && repository.state.HEAD;
        return {
          name: path.basename(root),
          root,
          branch: status.branch || (head && head.name) || 'Detached HEAD',
          upstream: status.upstream,
          ahead: status.ahead,
          behind: status.behind,
          hasUpstream: status.hasUpstream,
          upstreamGone: status.upstreamGone,
          files: status.files,
          lastCommit,
          unpushed,
          hasRemote: Boolean(repository.state && (repository.state.remotes || []).length),
          counts: status.counts,
          error: null
        };
      } catch (error) {
        return {
          name: path.basename(root),
          root,
          branch: (repository.state && repository.state.HEAD && repository.state.HEAD.name) || 'Unknown',
          upstream: '',
          ahead: 0,
          behind: 0,
          hasUpstream: false,
          upstreamGone: false,
          files: [],
          counts: emptyCounts(),
          error: error.message || String(error)
        };
      }
    });

    data.sort((a,b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
    latestRepositories = data;
    if (dashboardPanel) {
      await dashboardPanel.webview.postMessage({
        type: 'data',
        repositories: data,
        prefs: extensionContext.workspaceState.get(PREFS_KEY, {}),
        actionsEnabled: actionsEnabled(),
        lastUpdated: new Date().toISOString(),
        refreshIntervalSeconds: Math.round(getRefreshIntervalMs() / 1000),
        workspaceName: (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0] && vscode.workspace.workspaceFolders[0].name) || 'Workspace'
      });
    }
  } catch (error) {
    if (dashboardPanel) {
      await dashboardPanel.webview.postMessage({ type: 'fatalError', message: error.message || String(error) });
    }
  } finally {
    refreshInProgress = false;
    if (refreshQueued) {
      refreshQueued = false;
      refreshDashboard();
    }
  }
}

function startAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    refreshDashboard().catch((error) => console.error('[Project Git Dashboard] Refresh failed:', error));
  }, getRefreshIntervalMs());
}

function getRefreshIntervalMs() {
  const configured = Number(vscode.workspace.getConfiguration('projectGitDashboard').get('refreshIntervalSeconds', 30));
  const seconds = Number.isFinite(configured) ? Math.min(300, Math.max(5, configured)) : 30;
  return seconds * 1000;
}

async function readRepositoryStatus(gitPath, root) {
  const { stdout } = await execFileAsync(gitPath, [
    '-C', root,
    '--no-optional-locks', 'status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'
  ], { maxBuffer: 20 * 1024 * 1024, encoding: 'utf8', windowsHide: true });
  return parseStatus(stdout);
}

async function readLastCommit(gitPath, root) {
  try {
    const { stdout } = await execFileAsync(gitPath, ['-C', root, 'log', '-1', '--format=%ct%x00%s'],
      { encoding: 'utf8', windowsHide: true });
    const [time, subject] = stdout.trim().split('\0');
    return { time: Number(time) * 1000, subject: subject || '' };
  } catch {
    return null; // No commits yet.
  }
}

function actionsEnabled() {
  return vscode.workspace.getConfiguration('projectGitDashboard').get('enableGitActions', true);
}

// Writes go through the VS Code Git API, so credentials, hooks and signing behave as in Source Control.
async function runGitAction({ type, repoRoot, filePath, message }) {
  const repo = findRepository(repoRoot);
  const api = await getGitApi();
  const repository = api.repositories.find((item) => item.rootUri.fsPath === repoRoot);
  if (!actionsEnabled() || !repo || !repository) return;

  let succeeded = false;
  try {
    if (type === 'stage' || type === 'unstage') {
      const files = filePath === undefined
        ? repo.files.filter((file) => (type === 'stage' ? file.unstaged : file.staged))
        : repo.files.filter((file) => file.path === filePath);
      // Conflicts and nested repositories are left to Source Control.
      const paths = files.filter((file) => file.status !== 'C' && !file.nestedRepo)
        .flatMap((file) => [file.path, type === 'unstage' ? file.originalPath : null])
        .filter(Boolean)
        .map((relative) => path.join(repo.root, relative));
      if (!paths.length) return;
      await (type === 'stage' ? repository.add(paths) : repository.revert(paths));
    } else if (type === 'commit') {
      const text = typeof message === 'string' ? message.trim() : '';
      if (!text || !repo.files.some((file) => file.staged) || repo.files.some((file) => file.status === 'C')) return;
      await repository.commit(text);
    } else if (type === 'pull') {
      await pullFastForward(api.git.path, repo, repository);
    } else if (type === 'checkout') {
      if (!await switchBranch(api.git.path, repo, repository)) return;
    } else if (!await push(repo, repository)) {
      return;
    }
    succeeded = true;
  } catch (error) {
    vscode.window.showErrorMessage(`${repo.name}: ${type} failed. ${error.stderr || error.message || error}`);
  } finally {
    if (dashboardPanel) {
      await dashboardPanel.webview.postMessage({ type: 'actionDone', action: type, repoRoot, succeeded });
      await refreshDashboard();
    }
  }
}

async function push(repo, repository) {
  const head = repository.state.HEAD;
  if (!head || !head.name) throw new Error('Cannot push from a detached HEAD.');
  const publish = !repo.hasUpstream;
  const remotes = repository.state.remotes;
  const remote = publish ? (remotes.find((item) => item.name === 'origin') || remotes[0]) : null;
  if (publish && !remote) throw new Error('The repository has no remote.');

  const action = publish ? 'Publish' : 'Push';
  const target = publish ? `${remote.name}/${head.name}` : repo.upstream;
  const answer = await vscode.window.showWarningMessage(
    `${action} branch "${head.name}" of ${repo.name} to ${target}?`, { modal: true }, action);
  if (answer !== action) return false;
  if (publish) await repository.push(remote.name, head.name, true);
  else await repository.push();
  return true;
}

// Commits that a push would send. Without an upstream: commits that no remote has.
async function readUnpushed(gitPath, root, status) {
  if (status.hasUpstream && !status.ahead) return [];
  const range = status.hasUpstream ? ['@{upstream}..HEAD'] : ['HEAD', '--not', '--remotes'];
  try {
    const { stdout } = await execFileAsync(gitPath, ['-C', root, 'log', '--max-count=30', '--format=%h%x00%s', ...range, '--'],
      { encoding: 'utf8', windowsHide: true });
    return stdout.split('\n').filter(Boolean).map((line) => {
      const [hash, subject] = line.split('\0');
      return { hash, subject };
    });
  } catch {
    return []; // No commits yet.
  }
}

// Fetch goes through VS Code (credentials); the merge is local and refuses anything but a fast-forward.
async function pullFastForward(gitPath, repo, repository) {
  await repository.fetch();
  await execFileAsync(gitPath, ['-C', repo.root, 'merge', '--ff-only', '@{upstream}'],
    { encoding: 'utf8', windowsHide: true });
}

async function switchBranch(gitPath, repo, repository) {
  const { stdout } = await execFileAsync(gitPath,
    ['-C', repo.root, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'],
    { encoding: 'utf8', windowsHide: true });
  const refs = stdout.split('\n').filter(Boolean);
  const local = refs.filter((ref) => ref.startsWith('refs/heads/')).map((ref) => ref.slice('refs/heads/'.length));
  // Remote branches without a local one; checking out the short name creates a tracking branch.
  const remoteOnly = refs.filter((ref) => ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD'))
    .map((ref) => ref.slice('refs/remotes/'.length).split('/').slice(1).join('/'))
    .filter((name) => !local.includes(name));

  const items = [
    ...local.filter((name) => name !== repo.branch).map((name) => ({ label: name, description: 'local' })),
    ...[...new Set(remoteOnly)].map((name) => ({ label: name, description: 'from remote' }))
  ];
  if (!items.length) {
    vscode.window.showInformationMessage(`${repo.name} has no other branch.`);
    return false;
  }
  const choice = await vscode.window.showQuickPick(items, { placeHolder: `Switch ${repo.name} from "${repo.branch}" to…` });
  if (!choice) return false;
  await repository.checkout(choice.label);
  return true;
}

async function runBulkAction(type) {
  if (!actionsEnabled()) return;
  const failures = [];
  try {
    const api = await getGitApi();
    const open = latestRepositories
      .map((repo) => ({ repo, repository: api.repositories.find((item) => item.rootUri.fsPath === repo.root) }))
      .filter(({ repo, repository }) => repository && !repo.error);
    let targets;
    if (type === 'fetchAll') {
      targets = open.filter(({ repo }) => repo.hasRemote);
    } else {
      // Only branches that can be pushed cleanly; publishing stays a per-repository decision.
      targets = open.filter(({ repo }) => repo.hasUpstream && repo.ahead > 0 && !repo.behind);
      if (!targets.length) return;
      const detail = targets.map(({ repo }) => `${repo.name}: ${repo.branch} → ${repo.upstream} (${repo.ahead})`).join('\n');
      const answer = await vscode.window.showWarningMessage(
        `Push ${targets.length} repositories?`, { modal: true, detail }, 'Push all');
      if (answer !== 'Push all') return;
    }
    await mapLimit(targets, MAX_PARALLEL_STATUS, async ({ repo, repository }) => {
      try {
        await (type === 'fetchAll' ? repository.fetch() : repository.push());
      } catch (error) {
        failures.push(`${repo.name}: ${error.stderr || error.message || error}`);
      }
    });
    if (failures.length) {
      vscode.window.showErrorMessage(`${type === 'fetchAll' ? 'Fetch' : 'Push'} failed. ${failures.join(' | ')}`);
    }
  } finally {
    if (dashboardPanel) {
      await dashboardPanel.webview.postMessage({ type: 'actionDone', action: type, repoRoot: 'all' });
      await refreshDashboard();
    }
  }
}

// Only roots and files that came from the last status read are accepted from the webview.
function findRepository(repoRoot) {
  return latestRepositories.find((repo) => repo.root === repoRoot);
}

async function openFileDiff(repoRoot, filePath, group) {
  const repo = findRepository(repoRoot);
  const file = repo && repo.files.find((item) => item.path === filePath);
  if (!file) return;
  try {
    const absolutePath = path.join(repo.root, file.path);
    const workingUri = vscode.Uri.file(absolutePath);
    if (file.nestedRepo || await isDirectory(absolutePath)) {
      vscode.window.showInformationMessage(`${file.path} is a nested repository or submodule, so there is no file diff.`);
      return;
    }
    // Open conflicted files directly to get VS Code's merge tools.
    if (file.status === 'C' && await exists(absolutePath)) {
      await vscode.commands.executeCommand('vscode.open', workingUri, { preview: false });
      return;
    }

    const staged = group === 'staged';
    const oldPath = file.originalPath || file.path;
    let left;
    let right;
    let label;
    if (staged) {
      left = makeDiffUri('HEAD', repo.root, oldPath);
      right = makeDiffUri('index', repo.root, file.path);
      label = 'HEAD ↔ Index';
    } else {
      left = file.status === 'U' ? makeDiffUri('empty', repo.root, file.path) : makeDiffUri('index', repo.root, file.path);
      // The real file on the right side stays editable and up to date.
      right = await exists(absolutePath) ? workingUri : makeDiffUri('empty', repo.root, file.path);
      label = 'Index ↔ Working Tree';
    }
    await vscode.commands.executeCommand('vscode.diff', left, right, `${repo.name}: ${file.path} (${label})`, { preview: false });
  } catch (error) {
    vscode.window.showErrorMessage(`Could not open diff: ${error.message || error}`);
  }
}

async function openRepositoryTool(type, repoRoot) {
  const repo = findRepository(repoRoot);
  if (!repo) return;
  if (type === 'openTerminal') {
    vscode.window.createTerminal({ name: repo.name, cwd: repo.root }).show();
  } else {
    await vscode.commands.executeCommand('workbench.view.scm');
  }
}

async function exists(target) {
  try { await fs.promises.lstat(target); return true; } catch { return false; }
}

async function isDirectory(target) {
  try { return (await fs.promises.stat(target)).isDirectory(); } catch { return false; }
}

function makeDiffUri(ref, root, filePath) {
  return vscode.Uri.from({
    scheme: DIFF_SCHEME,
    path: `/${ref}/${path.basename(filePath)}`,
    query: JSON.stringify({ ref, root, filePath, unique: `${Date.now()}-${Math.random().toString(16).slice(2)}` })
  });
}

async function provideDiffContent(uri) {
  let request;
  try {
    request = JSON.parse(uri.query);
  } catch {
    return 'Unable to load diff content.';
  }
  if (request.ref !== 'HEAD' && request.ref !== 'index') return '';

  try {
    const api = await getGitApi();
    const spec = `${request.ref === 'HEAD' ? 'HEAD' : ''}:${request.filePath}`;
    const { stdout } = await execFileAsync(api.git.path, ['-C', request.root, 'show', spec],
      { maxBuffer: 30 * 1024 * 1024, encoding: 'buffer', windowsHide: true });
    if (stdout.includes(0)) return '[Binary file – preview is not available in the text diff.]';
    return stdout.toString('utf8');
  } catch {
    return ''; // The file does not exist on this side (added or deleted).
  }
}

function getWebviewHtml(webview) {
  const nonce = getNonce();
  const csp = ["default-src 'none'", "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`].join('; ');
  return fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8')
    .replace('__CSP__', csp).replace('__NONCE__', nonce);
}

function getNonce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let value = '';
  for (let i = 0; i < 32; i += 1) value += chars.charAt(Math.floor(Math.random() * chars.length));
  return value;
}

function deactivate() {
  stopWatching();
}

module.exports = { activate, deactivate };
