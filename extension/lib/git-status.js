'use strict';

function emptyCounts() {
  return { M: 0, A: 0, D: 0, U: 0, R: 0, C: 0, total: 0 };
}

function classifyStatus(code) {
  if (code === '??') return 'U';
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'C';
  if (code.includes('R')) return 'R';
  if (code.includes('A')) return 'A';
  if (code.includes('D')) return 'D';
  return 'M';
}

// Status of one side (index or working tree) of a porcelain code.
function sideStatus(letter) {
  return ['A', 'D', 'R'].includes(letter) ? letter : letter === 'C' ? 'A' : 'M';
}

function parseBranchHeader(header) {
  const text = header.replace(/^##\s*/, '').trim();
  const result = { branch: text || 'Unknown', upstream: '', ahead: 0, behind: 0, hasUpstream: false, upstreamGone: false };

  const tracking = text.match(/^(.+?)\.\.\.(.+?)(?:\s+\[([^\]]+)\])?$/);
  if (tracking) {
    const details = tracking[3] || '';
    result.branch = tracking[1];
    result.upstream = tracking[2];
    // "[gone]": the branch still has an upstream configured, but the remote ref was deleted.
    result.upstreamGone = details === 'gone';
    result.hasUpstream = !result.upstreamGone;
    result.ahead = Number((details.match(/ahead\s+(\d+)/) || [])[1] || 0);
    result.behind = Number((details.match(/behind\s+(\d+)/) || [])[1] || 0);
  } else {
    const noCommits = text.match(/^No commits yet on (.+)$/);
    if (noCommits) result.branch = noCommits[1];
    if (text.startsWith('HEAD (no branch)')) result.branch = 'Detached HEAD';
  }
  return result;
}

// Parses `git status --porcelain=v1 -z --branch` output.
function parseStatus(stdout) {
  const parts = stdout.split('\0');
  const branchInfo = parseBranchHeader(parts.shift() || '');
  const files = [];
  const counts = emptyCounts();

  for (let i = 0; i < parts.length; i += 1) {
    const record = parts[i];
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    let filePath = record.slice(3);
    let originalPath = null;
    // With -z, the old path of a rename/copy is the next record.
    if (code.includes('R') || code.includes('C')) {
      originalPath = parts[i + 1] || null;
      i += 1;
    }
    // A trailing slash means an untracked nested repository, not a file.
    const nestedRepo = filePath.endsWith('/');
    if (nestedRepo) filePath = filePath.slice(0, -1);

    const status = classifyStatus(code);
    const tracked = code !== '??' && status !== 'C';
    const staged = tracked && code[0] !== ' ';
    const unstaged = code === '??' || status === 'C' || code[1] !== ' ';
    files.push({
      path: filePath,
      originalPath,
      status,
      code,
      nestedRepo,
      staged,
      unstaged,
      stagedStatus: staged ? sideStatus(code[0]) : null,
      unstagedStatus: !unstaged ? null : tracked ? sideStatus(code[1]) : status
    });
    // Counted like Source Control: a file with staged and unstaged changes is two changes.
    for (const side of [files[files.length - 1].stagedStatus, files[files.length - 1].unstagedStatus]) {
      if (!side) continue;
      counts[side] += 1;
      counts.total += 1;
    }
  }
  return { ...branchInfo, files, counts };
}

// Runs fn over items with at most `limit` calls in flight; keeps the input order.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

module.exports = { emptyCounts, classifyStatus, parseBranchHeader, parseStatus, mapLimit };
