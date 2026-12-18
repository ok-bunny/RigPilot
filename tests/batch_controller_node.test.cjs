'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readStatic, functionLoader, deferred, nextTurn} = require('./helpers/controller_ui.cjs');

const html = readStatic('index.html');
const source = readStatic();
const fn = functionLoader(source);
const current = 'https://first.example.test';
const target = 'https://203.0.113.34';
const second = 'https://second.example.test';
const task = 'c'.repeat(32);
const snapshot = (overrides = {}) => ({
  nodes: [current, second, target], online: true, supported: true, current, switch: null, ...overrides,
});
function context() {
  const state = {user:{role:'admin'}, agentUpdates:[], commands:[]};
  const ctx = vm.createContext({state});
  vm.runInContext(['agentVersionAtLeast', 'controllerNodeIPv4', 'controllerNodeSupport',
    'controllerNodeTaskActive', 'controllerNodeBlocker', 'controllerNodeResult', 'controllerNodeSnapshot',
    'controllerNodeBatchBlocker', 'controllerNodeBatchOutcome', 'controllerNodeBatchEach'].map(fn).join('\n'), ctx);
  // Permit one synthetic TEST-NET-3 host in the isolated UI fixture only.
  const validIPv4 = ctx.controllerNodeIPv4;
  assert.equal(validIPv4('203.0.113.34'), false);
  ctx.controllerNodeIPv4 = host => host === '203.0.113.34' || validIPv4(host);
  return ctx;
}
test('admin node switch follows restart and is included in the mobile batch menu', () => {
  assert.match(html, /id="openMiningRestartBatchButton"[^>]+>批量重启挖矿<\/button>\s*<button id="openControllerNodeBatchButton"[^>]*admin-only[^>]*>批量切换节点<\/button>/);
  assert.match(html, /id="fleetBatch"[^>]*aria-controls="[^"]*openControllerNodeBatchButton"/);
  assert.match(source, /"\#openControllerNodeBatchButton"\)\.addEventListener\("click", openControllerNodeBatchDialog\)/);
  assert.match(html, /id="controllerNodeBatchSubmitButton"[^>]*disabled/);
});
test('batch eligibility uses the device origin, selected target, capability and task state', () => {
  const ctx = context();
  const agent = {name:'alpha',id:'one',status:'online',agent_version:'0.8.67',
    capabilities:['controller_node.switch.v1','controller_node.ipv4.v1'],controller_node:current.slice(8)};
  const row = {name:agent.name,snapshot:snapshot()};
  const reason = (changes={}, entry={}, url=target) => ctx.controllerNodeBatchBlocker({...agent,...changes}, {...row,...entry}, url);
  assert.equal(reason(),'');
  assert.match(reason({}, {}, current), /已在目标/);
  assert.ok(reason({}, {}, 'https://elsewhere.example.test'));
  assert.ok(reason({status:'offline'}));
  assert.ok(reason({name:'replaced'}));
  assert.ok(reason({agent_version:'0.8.66'}));
  assert.equal(reason({agent_version:'0.8.66'}, {}, second),'');
  assert.ok(reason({capabilities:['controller_node.switch.v1']}));
  assert.ok(reason({}, {snapshot: null}));
  assert.ok(reason({}, {snapshot:snapshot({current:second})}));
  assert.ok(reason({}, {snapshot:snapshot({switch:{status:'pending'}})}));
  assert.ok(reason({}, {measuring:true}));
  ctx.state.commands.push({agent_id:agent.id,status:'dispatched'});
  assert.ok(reason());
  ctx.state.commands = [];
  ctx.state.agentUpdates.push({agent_id:agent.id,status:'activating'});
  assert.ok(reason());
  ctx.state.agentUpdates = [];
  for (const role of ['operator','viewer']) {
    ctx.state.user.role=role;
    assert.ok(reason());
  }
});
test('only a new matching switch with a confirmed heartbeat can succeed', () => {
  const ctx=context();
  const row={snapshot:snapshot()};
  const result=(status,changes={},job={})=>ctx.controllerNodeBatchOutcome(row,
    ctx.controllerNodeSnapshot(snapshot({current:target,...changes,switch:{id:task,url:target,status,...job}})), target);
  assert.equal(result('pending').jobId,task);
  row.jobId=task;
  assert.equal(result('succeeded').kind,'accepted');
  assert.equal(result('succeeded',{current}).kind,'unknown');
  assert.equal(result('succeeded',{online:false}).kind,'unknown');
  assert.equal(result('succeeded',{}, {url:second}).kind,'unknown');
  assert.equal(result('succeeded',{}, {id:'b'.repeat(32)}).kind,'unknown');
  assert.equal(result('expired').kind,'unknown');
  assert.equal(result('unknown').kind,'unknown');
  assert.equal(result('failed').kind,'failed');
  assert.match(result('failed',{}, {reason:'probe'}).text,/验证失败/);
  assert.equal(ctx.controllerNodeBatchOutcome(row,null,target).kind,'unknown');
  row.snapshot.switch={id:task};
  assert.equal(result('succeeded').kind,'unknown');
});
test('the queue is bounded and stops dispatching after its view or session becomes stale', async () => {
  const ctx=context();
  const entries=Array.from({length:23},(_,i)=>i);
  const gate=deferred(),started=[];
  let active=true;
  const pending=ctx.controllerNodeBatchEach(entries,()=>active, async id=>{started.push(id);await gate.promise;});
  await nextTurn();
  assert.deepEqual(started,[0,1,2,3]);
  active=false;
  gate.resolve();
  await pending;
  assert.deepEqual(started,[0,1,2,3]);
  const done=[];
  await ctx.controllerNodeBatchEach(entries,()=>true, async id=>{done.push(id);await nextTurn();});
  assert.deepEqual(done,entries);
});
