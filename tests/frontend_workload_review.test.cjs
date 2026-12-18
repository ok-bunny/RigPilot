'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {readStatic, functionLoader} = require('./helpers/controller_ui.cjs');
const source = readStatic(), fn = functionLoader(source);

test('automatic workload refresh advances a selected preset but preserves a manually entered range', () => {
  const start = Date.UTC(2026, 10, 21, 6, 30), fields = {'#workloadFrom': {}, '#workloadTo': {}, '#workloadAgent': {value:'rig-1'}};
  let current = start, active = true;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [current])); } static now() { return current; } }
  const button = {dataset:{workloadPreset:'24'}, classList:{toggle(_key, value){active=value;}}};
  const ctx = vm.createContext({Date:Clock, URLSearchParams, WORKLOAD_MAX_RANGE_MS:336*3600000, state:{page:'workload'},
    $: selector => selector === '[data-workload-preset].active' ? (active ? button : null) : fields[selector],
    $$: () => [button]});
  const names = ['localDateTimeInputValue', 'setWorkloadPreset', 'workloadRangeForRequest'];
  if (source.includes('function applyWorkloadPresetRange(')) names.push('applyWorkloadPresetRange');
  vm.runInContext(names.map(fn).join('\n'), ctx);
  ctx.setWorkloadPreset(24, false);
  const first = ctx.workloadRangeForRequest();
  current += 15*60000;
  const next = ctx.workloadRangeForRequest();
  assert.equal(next.to.valueOf(), current);
  assert.equal(next.from.valueOf(), first.from.valueOf()+15*60000);
  assert.equal(next.to-next.from, 24*3600000);
  assert.equal(fields['#workloadTo'].value, ctx.localDateTimeInputValue(new Clock(current)));
  assert.equal(new URL(next.path,'https://fixture.test').searchParams.get('agent_id'),'rig-1');
  active = false;
  fields['#workloadFrom'].value='2026-11-15T07:30'; fields['#workloadTo'].value='2026-11-15T09:30';
  current += 60*60000;
  const custom = ctx.workloadRangeForRequest();
  assert.equal(custom.to.valueOf(),new Date('2026-11-15T09:30').valueOf());
  assert.equal(custom.from.valueOf(),new Date('2026-11-15T07:30').valueOf());
});

test('failed settlement write leaves the loaded draft editable and allows a successful retry', async () => {
  const draft='2026-11-21T09:20', input={value:draft}, button={}, status={classList:{add(){},remove(){}}};
  const fields={'#workloadSettlementNote':input, '#workloadSettlementNoteSave':button, '#workloadSettlementUseAsStart':{},
    '#workloadSettlementNoteStatus':status, '#workloadSettlementLegacyNote':{classList:{toggle(){}}}};
  let saves=0;
  const state={token:'test',authEpoch:1,user:{role:'operator'},settlementNoteLoaded:true,settlementNoteDirty:true,
    settlementNoteSaving:false,settlementNote:{revision:2}};
  const ctx=vm.createContext({state,document:{activeElement:null},$:s=>fields[s], WORKLOAD_SETTLEMENT_NOTE_PATH:'/api/workload-settlement-note',
    toast(){},formatTime:()=>'',async api(_path,{body}){ assert.equal(body.expected_revision,2); if (++saves===1) throw Error('暂时无法保存');
      return {settlement_at:body.settlement_at,revision:3}; }});
  vm.runInContext(['settlementIsoFromLocal','settlementLocalValue','renderWorkloadSettlementNote','useSavedSettlementAsWorkloadStart','saveWorkloadSettlementNote'].map(fn).join('\n'),ctx);
  assert.equal(await ctx.saveWorkloadSettlementNote(),false);
  assert.match(status.textContent,/暂时无法保存/);
  assert.equal(input.value,draft); assert.equal(input.readOnly,false); assert.equal(button.disabled,false);
  assert.equal(await ctx.saveWorkloadSettlementNote(),true); assert.equal(state.settlementNote.revision,3);
  state.settlementNoteLoaded=false;ctx.renderWorkloadSettlementNote();
  assert.equal(button.disabled,true);assert.equal(await ctx.saveWorkloadSettlementNote(),false);
  assert.equal(saves,2);
});

test('returning from the second miner configuration restores its parent scroll position and button focus', () => {
  const classList=()=>({add(){}, remove(){}});
  const state={flightMinerConfigPrefix:null,flightEditorReturnTop:0};
  const opener={focus(opts){assert.equal(opts.preventScroll,true);this.focused=true;}};
  const form={scrollTop:483,classList:classList(),querySelector(){return opener;}};
  const fields={classList:classList(),disabled:false,querySelector(){return {focus(){}};}};
  const nodes={'#flightForm':form,'#flightSecondaryFields':fields,'#flightDialog':{open:true},'#flightSecondaryAdvanced':{}};
  const context=vm.createContext({state,$:s=>nodes[s],$$:()=>[],requestAnimationFrame:cb=>cb()});
  vm.runInContext(['openFlightMinerConfig','closeFlightMinerConfig'].map(fn).join('\n'),context);
  context.openFlightMinerConfig('flightSecondary');assert.equal(form.scrollTop,0);
  form.scrollTop=250;
  context.closeFlightMinerConfig();
  assert.equal(form.scrollTop,483);
  assert.equal(opener.focused,true);
  context.closeFlightMinerConfig({restoreFocus:false});
  assert.equal(form.scrollTop,0);
});

function savedIntervalFixture() {
  const now = Date.parse('2026-12-16T10:12:37Z');
  class Clock extends Date { static now() { return now; } }
  const fields = {'#workloadFrom':{}, '#workloadTo':{}, '#workloadAgent':{value:'test-device'}, '#workloadError':{}};
  const buttons = [24,168,336].map(hours => {
    const b = {dataset:{workloadPreset:String(hours)}};
    b.classList={remove(){b.active=false;},toggle(_,v){b.active=v;}};
    return b;
  });
  const requests=[];
  const state={page:'workload', token:'test', workloadFollowSettlement:true, workloadRequestId:0,
    settlementNoteLoaded:true, settlementNote:{settlement_at:'2026-12-15T13:10:00+08:00',revision:3}};
  const ctx=vm.createContext({Date:Clock,URLSearchParams,state,WORKLOAD_MAX_RANGE_MS:336*3600000,
    $:s=>s==='[data-workload-preset].active'?buttons.find(b=>b.active):fields[s],$$:()=>buttons,
    renderWorkloadSummary(){},renderWorkloadFilterOptions(){},loadWorkloadOwners(){},
    api(path){return new Promise(resolve=>requests.push({path,resolve}));}});
  vm.runInContext(['localDateTimeInputValue','applyWorkloadPresetRange','setWorkloadPreset','savedSettlementRange',
    'workloadRangeForRequest','workloadRefreshDue','refreshWorkloadSummary','settlementLocalValue',
    'useSavedSettlementAsWorkloadStart'].map(fn).join('\n'),ctx);
  ctx.setWorkloadPreset(24,false,true);
  return {state,ctx,fields,buttons,requests};
}

test('saved settlement replaces the initial sliding day with the saved instant and keeps the device filter',()=>{
  const {ctx,state,buttons,fields}=savedIntervalFixture();
  const range=ctx.workloadRangeForRequest();
  const params=new URL(range.path,'https://example.invalid').searchParams;
  assert.equal(params.get('from'),'2026-12-15T05:10:00.000Z');
  assert.equal(params.get('to'),'2026-12-16T10:12:00.000Z');
  assert.equal(params.get('agent_id'),'test-device');
  assert.equal(fields['#workloadFrom'].value,ctx.settlementLocalValue(state.settlementNote.settlement_at));
  assert.ok(!buttons.some(b=>b.active));
  ctx.setWorkloadPreset(168,false);
  assert.equal(ctx.workloadRangeForRequest().to-ctx.workloadRangeForRequest().from,168*3600000);
  assert.equal(ctx.useSavedSettlementAsWorkloadStart(),true);
  assert.equal(ctx.workloadRangeForRequest().from.valueOf(),range.from.valueOf());
});

test('new saved boundary supersedes an in-flight read even if the new range is invalid',async()=>{
  const {ctx,state,requests}=savedIntervalFixture();
  const first=ctx.refreshWorkloadSummary();
  assert.equal(ctx.workloadRefreshDue(),false);
  state.settlementNote.settlement_at='2026-11-05T00:00:00Z';
  assert.equal(ctx.workloadRefreshDue(),true);
  assert.equal(await ctx.refreshWorkloadSummary(),false);
  assert.match(state.workloadError,/14 天/);
  assert.equal(state.workloadLoading,false);
  requests[0].resolve({stale:true});
  assert.equal(await first,false);
  assert.equal(state.workload,undefined);
  assert.equal(requests.length,1);
  ctx.setWorkloadPreset(24,false);
  assert.equal(ctx.workloadRangeForRequest().to-ctx.workloadRangeForRequest().from,24*3600000);
});

test('empty, unavailable and future settlements cannot silently substitute an unrelated interval',()=>{
  const {ctx,state}=savedIntervalFixture();
  state.settlementNote={legacy_note:'historical text',settlement_at:null};
  assert.equal(ctx.workloadRangeForRequest().to-ctx.workloadRangeForRequest().from,24*3600000);
  state.settlementNoteLoaded=false;state.settlementNoteError='unavailable';
  assert.throws(()=>ctx.workloadRangeForRequest(),/未能读取/);
  state.settlementNoteLoaded=true;
  state.settlementNote.settlement_at='2026-12-16T10:15:00Z';
  assert.throws(()=>ctx.workloadRangeForRequest(),/结算/);
});
