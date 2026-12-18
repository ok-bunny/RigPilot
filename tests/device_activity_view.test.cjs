'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {deferred, functionLoader, readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());

function fixture() {
  const state = {
    user: {role: 'admin'}, selectedAgent: {id: 'A', status: 'online'},
    deviceLogRequestId: 0, authEpoch: 0,
    deviceLog: {agentId: 'A', commands: [], audit: [], filter: 'all'},
  };
  const requests = {commands: deferred(), audit: deferred()};
  const ctx = vm.createContext({
    state, actionNames: {}, auditNames: {command_failed: 'event-4'},
    RUNTIME_CANCELLABLE_ACTIONS: new Set(['apply_gpu_profile']),
    renderDeviceActivity() {},
    api(path) { return requests[path.split('?')[0].split('/').pop()].promise; },
  });
  vm.runInContext(['escapeHtml', 'formatTime', 'commandStatus', 'commandErrorMessage',
    'deviceActivityMarkup', 'deviceAuditMatchesAgent', 'loadDeviceActivity'].map(fn).join('\n'), ctx);
  const markup = () => ctx.deviceActivityMarkup(state.selectedAgent);
  return {
    state, requests, markup,
    refresh: () => ctx.loadDeviceActivity(state.selectedAgent.id, {force: true}),
    rows(filter) {
      if (filter) state.deviceLog.filter = filter;
      return markup().replace(/<[^>]+>/g, '').match(/event-\d+/g) || [];
    },
  };
}

const at = index => new Date(Date.UTC(2026, 11, 15, 0, 0, index)).toISOString();
const task = (index, status = 'succeeded') => ({
  id: 'task-' + index, action: 'event-' + index, agent_id: 'A', status, created_at: at(index),
});
const audit = (index, action = 'event-' + index) => ({
  id: index, target_type: 'agent', target_id: 'A', actor: 'operator', action, created_at: at(index),
});

test('device history filters retain the timestamp order across command and audit records', () => {
  const {state, rows} = fixture();
  state.deviceLog.commands = [task(2, 'expired'), task(6), task(3, 'cancelled'), task(5, 'failed')];
  state.deviceLog.audit = [audit(1), audit(4, 'command_failed')];
  assert.deepEqual(rows(), ['event-6', 'event-5', 'event-4', 'event-3', 'event-2', 'event-1']);
  assert.deepEqual(rows('issues'), ['event-5', 'event-4', 'event-2']);
  assert.deepEqual(rows('tasks'), ['event-6', 'event-5', 'event-3', 'event-2']);
  assert.deepEqual(rows('audit'), ['event-4', 'event-1']);
  assert.equal(rows('all').length, 6);
});

test('all filters use the same most recent 60 records from the merged timeline', () => {
  const {state, rows} = fixture();
  state.deviceLog.commands = [task(0, 'failed'), task(61)];
  state.deviceLog.audit = Array.from({length: 60}, (_, i) => audit(i + 1));
  assert.deepEqual(rows(), Array.from({length: 60}, (_, i) => 'event-' + (61 - i)));
  assert.deepEqual(rows('tasks'), ['event-61']);
  assert.deepEqual(rows('issues'), []);
  assert.equal(rows('audit').length, 59);
});

test('activity names, errors and actors remain text, even when a record carries a control', () => {
  const {state, markup} = fixture();
  state.deviceLog.commands = [
    {...task(1, 'queued'), id: 'a" data-injected="1', action: '<b>task</b>'},
    {...task(2, 'failed'), error: '<img src=x>'},
  ];
  state.deviceLog.audit = [{...audit(3), actor: '<i>actor</i>'}];
  const html = markup();
  assert.match(html, /&lt;b&gt;task&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /&lt;i&gt;actor&lt;\/i&gt;/);
  assert.doesNotMatch(html, /<b>task|<img src=x|<i>actor| data-injected="/);
});

test('a partial refresh keeps the latest filter and the unavailable stream for this device', async () => {
  const {state, requests, refresh, rows} = fixture();
  state.deviceLog.commands = [task(1)];
  state.deviceLog.audit = [audit(2)];
  state.deviceLog.filter = 'tasks';
  const pending = refresh();
  assert.deepEqual(rows(), ['event-1']);
  state.deviceLog.filter = 'audit';
  requests.commands.resolve([task(3), {...task(4), agent_id: 'B'}]);
  requests.audit.reject(new Error('unavailable'));
  await pending;
  assert.equal(state.deviceLog.filter, 'audit');
  assert.ok(state.deviceLog.error);
  assert.deepEqual(rows(), ['event-2']);
  assert.deepEqual(rows('all'), ['event-3', 'event-2']);
});

test('switching devices never carries the previous timeline, filter or failed stream over', async () => {
  const {state, requests, refresh, rows} = fixture();
  state.deviceLog.commands = [task(1, 'failed')];
  state.deviceLog.filter = 'issues';
  state.selectedAgent = {id: 'B', status: 'online'};
  assert.deepEqual(rows(), []);
  const pending = refresh();
  requests.commands.reject(new Error('unavailable'));
  requests.audit.resolve([audit(2), {...audit(3), target_id: 'B'}]);
  await pending;
  assert.equal(state.deviceLog.filter, 'all');
  assert.deepEqual(rows(), ['event-3']);
  assert.deepEqual(rows('tasks'), []);
});

test('audit issues include failures, expiry, rejection and stalled updates, excluding follow-up actions', () => {
  const {state, markup} = fixture();
  state.deviceLog.audit = ['agent_update_activation_failed', 'command_expired',
    'flight_sheet_dispatch_rejected', 'agent_update_replacement_stalled',
    'agent_update_forensics_queued', 'command_cancelled'].map((action,i) => audit(i,action));
  state.deviceLog.filter = 'issues';
  const html = markup();
  assert.match(html,/agent_update_activation_failed/);
  assert.match(html,/command_expired/);
  assert.match(html,/flight_sheet_dispatch_rejected/);
  assert.match(html,/agent_update_replacement_stalled/);
  assert.doesNotMatch(html,/agent_update_forensics_queued|command_cancelled/);
});
