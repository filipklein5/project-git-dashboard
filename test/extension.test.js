// Runs extension.js against real Git repositories. Only the VS Code API is replaced by a small stand-in.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pgd-')));
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
  // Keep the developer's own Git settings (signing, hooks) out of the tests.
  GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1'
});
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function createRepository(name) {
  const remote = path.join(tmp, `${name}.git`);
  const dir = path.join(tmp, name);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  git(tmp, 'clone', '-q', remote, dir);
  git(dir, 'checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'app.js'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  git(dir, 'push', '-qu', 'origin', 'main');
  return dir;
}

const alpha = createRepository('alpha');
const beta = createRepository('beta');

let posted;
let onMessage;
let answer; // What the "user" clicks in the next dialog.
let pick;   // Which entry the "user" picks in the next quick pick.
const errors = [];
const commands = {};
const disposable = () => ({ dispose() {} });

const apiRepository = (dir) => ({
  rootUri: { fsPath: dir, toString: () => dir },
  state: {
    get HEAD() { return { name: git(dir, 'branch', '--show-current') }; },
    remotes: [{ name: 'origin' }],
    onDidChange: disposable
  },
  add: async (files) => git(dir, 'add', '-A', '--', ...files),
  revert: async (files) => git(dir, 'reset', '-q', 'HEAD', '--', ...files),
  commit: async (message) => git(dir, 'commit', '-qm', message),
  fetch: async () => git(dir, 'fetch', '-q'),
  push: async () => git(dir, 'push', '-q'),
  checkout: async (branch) => git(dir, 'checkout', '-q', branch)
});

const vscode = {
  ViewColumn: { One: 1 },
  Uri: { from: (parts) => parts, file: (fsPath) => ({ scheme: 'file', fsPath }), joinPath: () => ({}) },
  commands: {
    registerCommand: (id, handler) => { commands[id] = handler; return disposable(); },
    executeCommand: async () => {}
  },
  window: {
    createTreeView: () => ({ dispose() {} }),
    createWebviewPanel: () => ({
      visible: true,
      webview: {
        set html(value) {},
        onDidReceiveMessage: (handler) => { onMessage = handler; },
        postMessage: async (message) => { if (message.type === 'data') posted = message; }
      },
      onDidDispose: disposable,
      onDidChangeViewState: disposable,
      reveal() {},
      dispose() {}
    }),
    showWarningMessage: async () => answer,
    showQuickPick: async (items) => items.find((item) => item.label === pick),
    showInformationMessage: () => {},
    showErrorMessage: (message) => errors.push(message)
  },
  workspace: {
    workspaceFolders: [{ name: 'test' }],
    getConfiguration: () => ({ get: (key, fallback) => fallback }),
    onDidChangeConfiguration: disposable,
    registerTextDocumentContentProvider: disposable
  },
  extensions: {
    getExtension: () => ({
      isActive: true,
      exports: { getAPI: () => ({
        git: { path: 'git' },
        repositories: [alpha, beta].map(apiRepository),
        onDidOpenRepository: disposable,
        onDidCloseRepository: disposable
      }) }
    })
  }
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? vscode : originalLoad.call(this, request, ...rest);
};
const extension = require('../extension/extension.js');

const send = (type, dir, extra = {}) => onMessage({ type, repoRoot: dir, ...extra });
const repo = (dir) => posted.repositories.find((item) => item.root === dir);
const staged = (dir) => git(dir, 'diff', '--cached', '--name-only');
const remoteHead = (dir) => git(dir, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0];

test.before(async () => {
  extension.activate({ subscriptions: [], extensionUri: {}, workspaceState: { get: (k, v) => v, update: async () => {} } });
  await commands['projectGitDashboard.open']();
});

test.after(() => {
  extension.deactivate();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('lists repositories and changes', async () => {
  fs.appendFileSync(path.join(alpha, 'app.js'), 'two\n');
  await send('refresh');
  assert.strictEqual(posted.repositories.length, 2);
  assert.strictEqual(repo(alpha).counts.M, 1);
  assert.strictEqual(repo(beta).counts.total, 0);
});

test('stage and unstage', async () => {
  await send('stage', alpha, { filePath: 'app.js' });
  assert.strictEqual(staged(alpha), 'app.js');
  await send('unstage', alpha, { filePath: 'app.js' });
  assert.strictEqual(staged(alpha), '');
});

test('paths that are not in the status are ignored', async () => {
  await send('stage', alpha, { filePath: '../beta/app.js' });
  assert.strictEqual(staged(alpha), '');
});

test('commit needs a message', async () => {
  await send('stage', alpha);
  await send('commit', alpha, { message: '   ' });
  assert.strictEqual(git(alpha, 'log', '-1', '--format=%s'), 'init');
  await send('commit', alpha, { message: 'second' });
  assert.strictEqual(git(alpha, 'log', '-1', '--format=%s'), 'second');
  assert.deepStrictEqual(repo(alpha).unpushed.map((commit) => commit.subject), ['second']);
});

test('push happens only after confirmation', async () => {
  const before = remoteHead(alpha);
  answer = undefined;
  await send('push', alpha);
  await send('pushAll');
  assert.strictEqual(remoteHead(alpha), before);
  answer = 'Push all';
  await send('pushAll');
  assert.strictEqual(remoteHead(alpha), git(alpha, 'rev-parse', 'HEAD'));
});

test('fetch all, then fast-forward pull', async () => {
  const other = path.join(tmp, 'other');
  git(tmp, 'clone', '-q', path.join(tmp, 'beta.git'), other);
  git(other, 'commit', '-q', '--allow-empty', '-m', 'remote work');
  git(other, 'push', '-q');
  await send('fetchAll');
  assert.strictEqual(repo(beta).behind, 1);
  await send('pull', beta);
  assert.strictEqual(git(beta, 'log', '-1', '--format=%s'), 'remote work');
});

test('pull refuses a diverged branch', async () => {
  const other = path.join(tmp, 'other');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'their change');
  git(other, 'push', '-q');
  git(beta, 'commit', '-q', '--allow-empty', '-m', 'my change');
  errors.length = 0;
  await send('pull', beta);
  assert.strictEqual(git(beta, 'log', '-1', '--format=%s'), 'my change');
  assert.strictEqual(errors.length, 1);
});

test('switches branch', async () => {
  git(alpha, 'branch', 'feature');
  pick = 'feature';
  await send('checkout', alpha);
  assert.strictEqual(git(alpha, 'branch', '--show-current'), 'feature');
  assert.strictEqual(repo(alpha).branch, 'feature');
});
