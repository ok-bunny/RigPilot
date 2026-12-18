'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {functionLoader, readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());

function logView() {
  const session = {
    previousBySource: new Map(), lines: [], dropped: 0, activeTab: 'all',
    search: '', kind: 'all', pausedLines: null,
  };
  const output = {scrollHeight: 100, clientHeight: 100, scrollTop: 0};
  const tabs = {};
  const ctx = vm.createContext({
    state: {liveMinerLog: session},
    $: selector => ({'#liveMinerLogTabs': tabs, '#liveMinerLogOutput': output}[selector]),
  });
  vm.runInContext(['escapeHtml', 'minerLogLineKind', 'liveMinerLogOverlap',
    'appendLiveMinerLogSnapshot', 'liveMinerLogRoleLabel', 'liveMinerLogHighlight',
    'liveMinerLogLineMarkup', 'minerLogErrorMarkup', 'renderLiveMinerLogs'].map(fn).join('\n'), ctx);
  return {
    session, output,
    append(lines, role = 'primary') {
      ctx.appendLiveMinerLogSnapshot(session, {logs: [{role, source: 'stdout', lines}]});
    },
    rows() {
      ctx.renderLiveMinerLogs();
      return [...output.innerHTML.matchAll(/data-log-sequence="(\d+)"/g)].map(match => Number(match[1]));
    },
  };
}

test('live log filters update interior matches even when the first and last rows are unchanged', () => {
  const {session, append, rows} = logView();
  append(['GPU[0] error', 'GPU0 error', 'GPU[0] warning', 'GPU[0] failed']);
  append(['GPU[0] error'], 'secondary');
  assert.deepEqual(rows(), [0, 1, 2, 3, 4]);
  session.search = '  gpu[0]  ';
  assert.deepEqual(rows(), [0, 2, 3, 4]);
  session.kind = 'error';
  assert.deepEqual(rows(), [0, 3, 4]);
  session.activeTab = 'primary';
  assert.deepEqual(rows(), [0, 3]);
  session.search = '';
  assert.deepEqual(rows(), [0, 1, 3]);
  session.kind = 'all';
  assert.deepEqual(rows(), [0, 1, 2, 3]);
});

test('live log filters operate on paused history while new, deduplicated lines accumulate', () => {
  const {session, append, rows, output} = logView();
  append(['ready', 'first share']);
  assert.deepEqual(rows(), [0, 1]);
  session.pausedLines = session.lines.slice();
  append(['first share', 'second share']);
  assert.equal(session.lines.length, 3);
  assert.deepEqual(rows(), [0, 1]);
  session.kind = 'share';
  assert.deepEqual(rows(), [1]);
  session.search = 'second';
  assert.deepEqual(rows(), []);
  assert.match(output.innerHTML, /没有匹配/);
  session.pausedLines = null;
  assert.deepEqual(rows(), [2]);
  session.search = '';
  assert.deepEqual(rows(), [1, 2]);
});

test('live log search checks message text only and leaves the empty state on a new match', () => {
  const {session, append, rows, output} = logView();
  append(['ready']);
  session.search = 'stdout';
  assert.deepEqual(rows(), []);
  assert.match(output.innerHTML, /没有匹配/);
  append(['ready', 'stdout stream active']);
  assert.deepEqual(rows(), [1]);
  assert.doesNotMatch(output.innerHTML, /没有匹配/);
});

test('a pool hostname does not trigger the error filter, but an invalid share still does', () => {
  const {session, append, rows} = logView();
  append(['New job from pool.example.invalid:4100', 'Invalid share from GPU 2', 'Error: connection lost to pool.example.invalid']);
  session.kind = 'error';
  assert.deepEqual(rows(), [1, 2]);
  session.kind = 'pool';
  assert.deepEqual(rows(), [0]);
});
