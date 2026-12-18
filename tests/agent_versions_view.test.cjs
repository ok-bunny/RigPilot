'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readStatic, functionLoader} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());

test('version history filters use the returned jobs and keep stalled updates out of normal progress', () => {
  const state = {agentUpdates: ['queued','activating','dispatched','activating','succeeded','expired','failed','cancelled']
    .map((status,i)=>({status,agent_name:'unit-'+i,command_id:'c'+i,source_version:'1.0.0',target_version:'1.0.1',
      stalled_at:i===3?'2026-12-16T00:00:00Z':null,error:i===6?'<b>failure</b>':null}))};
  const body = {closest() {return this}};
  const controls = {'#agentUpdateTableBody':body,'#agentUpdateStatusFilter':{value:'all'},'#updateCount':{},
    '#agentUpdateEmpty':{classList:{toggle(_,value){body.visible=value;}}}, '#agentUpdateEmpty h3':{}, '#agentUpdateEmpty p':{}};
  const harness = vm.createContext({state,$:s=>controls[s],$$:()=>[],agentUpdateStatusLabels:{},formatTime:()=>'',formatBytes:()=>'',
    agentUpdateRetryTarget:()=>null, setTableVisible:()=>{}});
  vm.runInContext(['escapeHtml','renderAgentUpdates'].map(fn).join('\n'),harness);
  function select(value) {
    controls['#agentUpdateStatusFilter'].value=value;
    harness.renderAgentUpdates();
    const rows=[...body.innerHTML.matchAll(/unit-(\d+)/g)].map(m=>Number(m[1]));
    assert.equal(controls['#updateCount'].textContent,String(rows.length));
    assert.equal(body.visible,rows.length>0);
    return rows;
  }
  assert.deepEqual(select('pending'),[0,1,2]);
  assert.deepEqual(select('issues'),[3,5,6]);
  assert.match(body.innerHTML,/疑似卡滞/);
  assert.match(body.innerHTML,/&lt;b&gt;failure/);
  assert.doesNotMatch(body.innerHTML,/data-cancel-agent-update/);
  assert.deepEqual(select('cancelled'),[7]);
  assert.deepEqual(select('succeeded'),[4]);
  state.agentUpdates[4].status='failed';
  assert.deepEqual(select('succeeded'),[]);
  assert.deepEqual(select('all'),[0,1,2,3,4,5,6,7]);
  assert.match(body.innerHTML,/data-cancel-agent-update="c0"/);
});

test('a confirmation is tied to the single device that was selected', () => {
  const elements={'#agentUpdateConfirm':{checked:true},'#agentUpdateForm':{dataset:{releaseId:'r'}},'#agentUpdateAgent':{value:'b'},
    '#agentUpdateEligibilityDetail':{classList:{remove(){},toggle(){}}}};
  const ctx=vm.createContext({$:s=>elements[s],state:{agents:[{id:'b',name:'Rig B'}],agentReleases:[{id:'r',version:'1.0.1'}]},
    agentUpdateEligibility:()=>({eligible:true,reason:'兼容'})});
  vm.runInContext(fn('syncAgentUpdateSelection'),ctx);
  ctx.syncAgentUpdateSelection();
  assert.equal(elements['#agentUpdateConfirm'].checked,false);
  assert.match(elements['#agentUpdateEligibilityDetail'].textContent,/Rig B/);
});

test('changing package platform clears the previous file and visible selection together', () => {
  const elements={'#agentReleasePlatform':{value:'linux'},'#agentReleaseFile':{value:'prior.zip'},
    '#agentReleaseFileName':{textContent:'prior.zip'},'#agentReleaseArchiveLabel':{},'#agentReleaseArchiveHint':{},'#agentReleaseFileHint':{}};
  const ctx=vm.createContext({$:s=>elements[s]});
  vm.runInContext(fn('syncAgentReleasePlatform'),ctx);
  ctx.syncAgentReleasePlatform();
  assert.equal(elements['#agentReleaseFile'].value,'');
  assert.doesNotMatch(elements['#agentReleaseFileName'].textContent,/prior/);
  assert.match(elements['#agentReleaseFile'].accept,/\.tar\.gz/);
});
