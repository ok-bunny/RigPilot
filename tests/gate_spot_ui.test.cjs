'use strict';
const {functionLoader, readStatic} = require('./helpers/controller_ui.cjs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const fn = functionLoader(readStatic());
function client(api) {
  const ctx = vm.createContext({api});
  vm.runInContext(['normalizeGatePair', 'loadGateSpot'].map(fn).join('\n'), ctx);
  return ctx;
}
const sample = {
  currency_pair: 'PEARL_USDT', last:'0.00000000000120', highest_bid:'0.00000000000119',
  lowest_ask:null, fetched_at:'2026-01-02T00:00:00+00:00', stale:false,
};

test('Gate accepts shorthand and explicit quote currencies and rejects ambiguous inputs', () => {
  const {normalizeGatePair: pair} = client();
  for (const text of ['pearl', ' PEARL / usdt ', 'pearl-usdt', 'PEARL_USDT']) assert.equal(pair(text),'PEARL_USDT');
  assert.equal(pair('eth/btc'),'ETH_BTC');
  assert.equal(pair('1000abc'),'1000ABC_USDT');
  for (const text of ['', null, 'BTC/', 'USD_USD','BTC_USDT_BTC', 'TO KEN', '₿', 'X'.repeat(25),
      'PEARL?x=1', 'https://example.invalid/', 'ABC_USDT&limit=10']) assert.equal(pair(text),'');
});

test('spot requests use the controller API and preserve precision and a missing ask', async () => {
  const signal = {};
  const ui = client(async (url, options) => {
    assert.equal(url, '/api/market/gate/spot?currency_pair=PEARL_USDT');
    assert.equal(options.signal, signal);
    assert.equal(options.cache, 'no-store');
    return sample;
  });
  const quote = await ui.loadGateSpot('PEARL_USDT',signal);
  assert.equal(quote.last,sample.last);
  assert.equal(quote.lowest_ask,null);
});

test('spot display rejects mismatches, invalid values and quotes without freshness', async () => {
  for (const patch of [{currency_pair:'BTC_USDT'}, {last:'0'}, {highest_bid:'-1'},
      {lowest_ask:'NaN'}, {highest_bid:5}, {stale:undefined}, {fetched_at:'invalid'}]) {
    const ui = client(async () => ({...sample,...patch}));
    await assert.rejects(ui.loadGateSpot('PEARL_USDT'),/行情数据无效/);
  }
});
