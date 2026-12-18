'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const vm = require('node:vm');
const {functionLoader, readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());
const context = vm.createContext({});
vm.runInContext(['gpuNumberValue','telemetryTrendModel'].map(fn).join('\n'), context);
const point = (second, cpu, memory) => ({
  recorded_at: second === null ? null : new Date(1000*second).toISOString(),
  metrics: {cpu_percent:cpu, memory_percent:memory},
});

test('plot positions use real timestamps, with zero included in means but missing samples excluded',()=>{
  const data = context.telemetryTrendModel([point(10, 0, 30), point(11, 30, '40'), point(20, 60, null)]);
  assert.equal(data.timed, true);
  assert.equal(data.rows[1].position, 0.1);
  assert.deepEqual({...data.cpu}, {last:60, mean:30, peak:60});
  assert.deepEqual({...data.memory}, {last:null, mean:35, peak:40});
  assert.equal(data.rows[2].memory, null);
});

test('invalid or out-of-range metric values are gaps, never false measurements',()=>{
  const samples=[false,true,null,undefined,' ',NaN,-1,101,Infinity,{},[]].map((v,i)=>point(i,v,100));
  const data=context.telemetryTrendModel(samples);
  assert.deepEqual({...data.cpu},{last:null,mean:null,peak:null});
  assert.deepEqual({...data.memory},{last:100,mean:100,peak:100});
  assert.equal(context.telemetryTrendModel([]).rows.length,0);
});

test('a lone point is centered and unusable time ranges fall back to sample order',()=>{
  assert.equal(context.telemetryTrendModel([point(0, 20, 0)]).rows[0].position,0.5);
  for (const times of [[2,2,2],[1,null,3],[3,2,4]]) {
    const data=context.telemetryTrendModel(times.map(t=>point(t, 5, 0)));
    assert.equal(data.timed,false);
    assert.deepEqual(Array.from(data.rows,row=>row.position),[0,0.5,1]);
  }
});
