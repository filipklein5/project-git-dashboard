const test = require('node:test');
const assert = require('node:assert');
const { classifyStatus, parseBranchHeader, parseStatus, mapLimit } = require('../extension/lib/git-status');

test('branch header', () => {
  const b = parseBranchHeader('## main...origin/main [ahead 2, behind 3]');
  assert.deepStrictEqual([b.branch, b.upstream, b.ahead, b.behind, b.hasUpstream], ['main', 'origin/main', 2, 3, true]);
  const gone = parseBranchHeader('## main...origin/main [gone]');
  assert.deepStrictEqual([gone.upstreamGone, gone.hasUpstream], [true, false]);
  assert.strictEqual(parseBranchHeader('## No commits yet on dev').branch, 'dev');
  assert.strictEqual(parseBranchHeader('## HEAD (no branch)').branch, 'Detached HEAD');
});

test('status codes', () => {
  const expected = { '??': 'U', UU: 'C', AA: 'C', DD: 'C', 'R ': 'R', 'A ': 'A', ' D': 'D', ' M': 'M', ' T': 'M' };
  for (const [code, status] of Object.entries(expected)) assert.strictEqual(classifyStatus(code), status, code);
});

test('renames, nested repositories and staged/unstaged sides', () => {
  const { files, counts } = parseStatus('## main\0RM new.txt\0old.txt\0?? sub/\0MM a b.txt\0UU c\0');
  // RM and MM are two changes each, the nested repository and the conflict one each.
  assert.strictEqual(counts.total, 6);
  assert.deepStrictEqual([counts.R, counts.M, counts.U, counts.C], [1, 3, 1, 1]);
  assert.deepStrictEqual([files[0].originalPath, files[0].stagedStatus, files[0].unstagedStatus], ['old.txt', 'R', 'M']);
  assert.deepStrictEqual([files[1].path, files[1].nestedRepo, files[1].staged], ['sub', true, false]);
  assert.deepStrictEqual([files[2].staged, files[2].unstaged], [true, true]);
  assert.deepStrictEqual([files[3].staged, files[3].unstagedStatus], [false, 'C']);
});

test('mapLimit keeps order and respects the limit', async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 4, 2, 3], 2, async (ms) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, ms));
    active -= 1;
    return ms;
  });
  assert.deepStrictEqual(out, [5, 1, 4, 2, 3]);
  assert.strictEqual(peak, 2);
});
