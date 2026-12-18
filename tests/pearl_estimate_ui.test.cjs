'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const {functionLoader,readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());
const now = Date.now();
const ts = delta => new Date(now + delta).toISOString();
const ctx = vm.createContext({HASHRATE_UNITS:['H/s','kH/s','MH/s','GH/s','TH/s','PH/s','EH/s']});
vm.runInContext(['workloadOwnerAgentId','overviewFreshOnlineAgent','workloadCanonicalCoin','miningStatusForAgent',
  'miningDisplayState','miningProcessIsConfirmed','miningHashrateDetails','miningHashrateRole','miningHashrateDetailIsFresh',
  'miningHashrateObservedValue','hashrateToHps','hasHashrateAmount','pearlOwnerHashrate','pearlEstimates'].map(fn).join('\n'),ctx);
const leg = (coin='PEARL',rate=100,role='primary')=>({coin,hashrate:rate,role,algorithm:'pearlhash',hashrate_unit:'TH/s',stats_updated_at:ts(0)});
function rig(id,details=[leg()],extra={}) {
  const mining_status={coin:'PEARL',state:'running',configured:true,checked_at:ts(0),stats_updated_at:ts(0),
    stats_state:'fresh',hashrate_details:details,...extra};
  return {id,name:'Duplicate name',status:'online',last_seen:ts(0),metrics:{mining_status}};
}
const groups = new Map([['a',{id:'north'}],['b',{id:'north'}],['c',{id:'south'}]]);
const rate=(agents,scope='all')=>({...ctx.pearlOwnerHashrate(agents,scope,groups)});

test('earned PRL uses only fresh PEARL or PRL work from the specified membership',()=>{
  const a=rig('a',[leg(),leg('XMR',990,'secondary')]);
  const b=rig('b',[{...leg('prl',2),hashrate_unit:'PH/s'}]);
  const c=rig('c',[leg('ETC',200)]);
  const all=[a,b,c,a,rig('extra')];
  assert.deepEqual(rate(all,'owner:north'),{hps:2.1e15,reporting:2,members:2});
  assert.deepEqual(rate(all,'owner:south'),{hps:null,reporting:0,members:1});
  assert.deepEqual(rate(all,'agent:extra'),{hps:1e14,reporting:1,members:1});
  assert.deepEqual(rate(all),{hps:2.2e15,reporting:3,members:4});
  assert.equal(rate(all,'owner:removed').hps,null);
});

test('secondary fallback, duplicate and aggregate rates cannot inflate a projected payout',()=>{
  const duplicate={...leg('PRL'),algorithm:'pearl'};
  const a=rig('a',[leg(),duplicate,leg('',500,'secondary'),leg('PEARL',600,'total')]);
  assert.equal(rate([a]).hps,1e14);
  const b=rig('b',[leg('XMR'),leg('PRL',3,'secondary')]);
  assert.equal(rate([b]).hps,3e12);
  assert.equal(rate([rig('c',[leg(),leg('PRL',50,'secondary')],{degraded:true,running_roles:['secondary']})]).hps,5e13);
});
test('offline, unverified or stale devices are not zero-valued readings',()=>{
  for(const a of [{...rig('a'),status:'offline'},{...rig('a'),last_seen:ts(-121000)},
    rig('a',[leg()],{state:'stopped'}),rig('a',[leg()],{stats_state:'stale'}),
    rig('a',[{...leg(),stats_updated_at:ts(-45000)}]),rig('a',[{...leg(),hashrate_unit:'unknown'}])]){
    assert.equal(rate([a]).hps,null);
  }
  assert.deepEqual(rate([rig('a',[leg('PEARL',0)])]),{hps:0,reporting:1,members:1});
});
test('fees, net and CNY scale independently from full precision PH per day, monthly means 30 days',()=>{
  const rows=ctx.pearlEstimates(2.5e15,9.6,0.02,1.5,7);
  [1,24,168,720].forEach((gross,i)=>{
    assert.ok(Math.abs(rows[i].fee-gross*0.02)<1e-10);
    assert.ok(Math.abs(rows[i].net-gross*0.98)<1e-10);
    assert.ok(Math.abs(rows[i].cny-gross*0.98*1.5*7)<1e-10);
  });
});
test('missing price or FX hides CNY only; missing fee, output and hashrate stay unknown',()=>{
  for (const [price,fx] of [[null,7],[1,0],[NaN,7],[1,null]]) {
    const daily=ctx.pearlEstimates(1e15,3,0,price,fx)[1];
    assert.deepEqual({...daily},{fee:0,net:3,cny:null});
  }
  for (const args of [[null,3,0.02],[2e15,null,0.02],[1e15,8,null],[1e15,8,1.5]]) {
    assert.deepEqual({...ctx.pearlEstimates(...args,1,7)[1]},{fee:null,net:null,cny:null});
  }
  assert.deepEqual({...ctx.pearlEstimates(1e15,0,0.02,1,7)[1]},{fee:0,net:0,cny:0});
});
