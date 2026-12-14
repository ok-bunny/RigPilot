'use strict';
const {functionLoader, readStatic} = require('./helpers/controller_ui.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fn = functionLoader(readStatic());
const ui = vm.createContext({
  cpuTemperatureC: metrics => metrics.cpu_temperature_c ?? null,
  gpuMetricUuid: gpu => gpu.uuid || '',
  fullGpuPciAddress: value => value || '',
  gpuMetricIndex: gpu => gpu.index ?? null,
});
vm.runInContext(['escapeHtml','overviewFreshOnlineAgent','overviewGpuTelemetry',
                 'overviewFormatPower','fleetCardMetrics'].map(fn).join('\n'), ui);
const gpu = {index:0, uuid:'sample-a', power_w:120, temperature_c:60};
const rate = {coin:'PEARL',amount:'109 TH/s'};
function card(gpus, fields={}, rows=[rate]) {
  return ui.fleetCardMetrics({status:'online',last_seen:new Date().toISOString(),
    metrics:{gpus,cpu_temperature_c:45},...fields}, {rows});
}

test('cards deduplicate readings, preserve zeros and do not add unlike rate units',()=>{
  const result=card([gpu,gpu,{index:1,power_w:10,temperature_c:75}],{},[
    {...rate,roleLabel:'GPU'}, {coin:'SAMPLE<2>',roleLabel:'CPU',amount:'0 kH/s'}]);
  assert.match(result,/130 <small>W/);
  assert.match(result,/is-hot[^]*75 <small>°C/);
  assert.match(result,/109 <small>TH\/s/);
  assert.match(result,/0 <small>kH\/s/);
  assert.match(result,/SAMPLE&lt;2&gt;/);
  assert.doesNotMatch(result,/SAMPLE<2>/);
  assert.match(card([{...gpu,power_w:0}]),/0 <small>W/);
});

test('cards withhold incomplete totals without masking valid independent readings',()=>{
  for (const invalid of [null, '', ' ', false, -2, Infinity]) {
    const result=card([gpu,{index:1,power_w:invalid,temperature_c:50}]);
    assert.doesNotMatch(result,/<small>W/);
    assert.match(result,/60 <small>°C/);
  }
  assert.doesNotMatch(card([gpu,{index:1,temperature_c:null}]),/<small>°C/);
  assert.match(card([{...gpu,driver_available:false}]),/驱动异常/);
  assert.match(card([]),/CPU 温度[^]*45 <small>°C/);
  assert.doesNotMatch(card(undefined),/CPU 温度/);
});

test('offline and stale cards cannot replay a previous reading',()=>{
  for (const patch of [{status:'offline'},{last_seen:null},{last_seen:new Date(0).toISOString()}]) {
    assert.doesNotMatch(card([gpu],patch),/109|120|60|<small>/);
  }
});
