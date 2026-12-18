'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readStatic, functionLoader} = require('./helpers/controller_ui.cjs');
const source = readStatic();
const fn = functionLoader(source);

function fixture() {
  const state = {fleetNodesVisible:false};
  const ui = vm.createContext({state});
  vm.runInContext(['escapeHtml','fleetNodeMarkup'].map(fn).join('\n'), ui);
  return {render:ui.fleetNodeMarkup, state};
}

const agent = {id:'row-1',name:'设备 A',status:'online',controller_node:'203.0.113.17',
  public_ip:'198.51.100.48',local_ip:'192.0.2.11'};

test('one toolbar eye before refresh controls the entire device list',()=>{
  const html = readStatic('index.html');
  assert.equal((html.match(/id="fleetNodeVisibility"/g)||[]).length,1);
  assert.match(html,/<button id="fleetNodeVisibility"[^>]*hidden[^>]*aria-controls="deviceTableBody"[^>]*aria-pressed="false"[^>]*>[^]*?<\/button>\s*<button id="refreshButton"/);
  assert.match(fn('deviceTableRow'),/class="fleet-col-agent">\$\{agentVersionCellMarkup\(agent\)\}\$\{fleetNodeMarkup\(agent\)\}/);
  assert.doesNotMatch(fn('fleetNodeMarkup'), /<button|<svg|data-fleet-node-toggle/);
  assert.match(fn('logout'), /fleetNodesVisible: false/);
});

test('both address eyes show a slash while masked and an open eye when revealed',()=>{
  const html = readStatic('index.html');
  const css = readStatic('styles.css');
  for (const id of ['fleetNodeVisibility', 'drawerNetworkVisibility']) {
    const button = html.match(new RegExp('<button id="' + id + '"[^]*?</button>'))?.[0];
    assert.match(button, /aria-pressed="false"[^>]*>[^]*?<path class="address-eye-slash"/);
  }
  assert.match(css, /:is\(#fleetNodeVisibility,\s*#drawerNetworkVisibility\)\[aria-pressed="true"\]\s+\.address-eye-slash\s*\{\s*display:\s*none/);
  assert.doesNotMatch(css, /\[aria-pressed="false"\]\s+\.address-eye-slash/);
});

test('the default mask omits all raw addresses, including from titles, and never substitutes the rig IP',()=>{
  const {render,state}=fixture();
  for(const visible of [false,true]) {
    state.fleetNodesVisible=visible;
    for(const missing of [null,undefined,'   ',47]) {
      const html=render({...agent,controller_node:missing});
      assert.match(html,/待上报/);
      assert.doesNotMatch(html,/is-masked|192\.0\.2|198\.51/);
    }
  }
  state.fleetNodesVisible=false;
  const html=render(agent);
  assert.match(html,/is-masked/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g,''),/节点/);
  for (const value of [agent.controller_node,agent.public_ip,agent.local_ip]) assert(!html.includes(value));
});

test('the global switch covers IPv4, hostnames and last reported addresses without revealing markup',()=>{
  const {render,state}=fixture();
  for(const address of [agent.controller_node,'edge.example.test','2001:db8::1']) {
    const item={...agent,status:'offline',controller_node:address};
    assert(!render(item).includes(address));
    state.fleetNodesVisible=true;
    const html=render(item);
    assert(html.includes(address));
    assert.match(html,/上次上报/);
    assert.doesNotMatch(html,/is-masked|节点/);
    state.fleetNodesVisible=false;
    assert(!render(item).includes(address));
  }
  state.fleetNodesVisible=true;
  assert.match(render({...agent,controller_node:'<svg onload="alert(1)">'}), /&lt;svg onload=&quot;alert/);
});
