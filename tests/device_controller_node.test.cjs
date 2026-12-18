'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {deferred, functionLoader, nextTurn, readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());
const hosts = Array.from({length: 5}, (_, i) => 'https://node-' + i + '.example.test');
const target = hosts[3];
const ip = 'https://203.0.113.34';
const mixed = [hosts[0], ip, target];
const ipv4 = 'controller_node.ipv4.v1';
const latency = 'controller_node.latency.v1';
const job = (status, fields = {}) => ({id: 'a'.repeat(32), status, url: target, reason: null, ...fields});
const snapshot = (changes = {}) => ({nodes: hosts, current: hosts[0], supported: true, online: true, switch: null, ...changes});

function fixture() {
  const agent = {id: 'demo/one', name: '<b>Demo</b>', status: 'online', agent_version: '0.8.66',
    controller_node: 'node-0.example.test', capabilities: ['controller_node.switch.v1']};
  const state = {selectedAgent: agent, token: 'synthetic', authEpoch: 3, user: {role: 'admin'}, commands: [], agentUpdates: []};
  const requests = [], restores = [], confirmations = [], timers = new Map();
  let lastMeasurement = {id: null, status: 'idle', results: []};
  let confirmed = true, serial = 0, refreshes = 0;
  const element = () => ({
    dataset: {}, classList: {toggle() {}},
    events: {}, addEventListener(key, f) { this.events[key] = f; }, setAttribute() {}, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; this.events.close(); }, remove() {},
  });
  const fields = Object.fromEntries(['[data-node-close]', '[data-node-refresh]', '[data-node-submit]', '.node-switch-status',
    '.node-switch-current', '.node-switch-options', '.node-switch-note', '#openControllerNode',
    '[data-node-latency]', '.node-latency-note'].map(id => [id, element()]));
  const results = [];
  const ctx = vm.createContext({
    state, AbortController, $: s => fields[s],
    $$: s => {
      assert.equal(s, '.node-latency');
      const count = state.controllerNodeView.data?.nodes.length || 0;
      while (results.length < count) results.push(element());
      results.length = count;
      return results;
    },
    document: {createElement: element, body: {append() {}}},
    window: {
      confirm(text) { confirmations.push(text); return confirmed; },
      setTimeout(cb, ms) { const id = ++serial; timers.set(id, {cb, ms}); return id; },
      clearTimeout(id) { timers.delete(id); },
    },
    refreshAll: async () => { refreshes++; },
    api(path, options) {
      if (path.endsWith('/controller-node/latency') && !options.method && state.controllerNodeView.latency?.restoring) {
        restores.push({path, options});
        return Promise.resolve(lastMeasurement);
      }
      const request = deferred();
      requests.push({path, options, ...request});
      return request.promise;
    },
  });
  const helpers = ['agentVersionAtLeast','escapeHtml','deviceNetworkMarkup','controllerNodeIPv4','controllerNodeSupport',
    'controllerNodeTaskActive','controllerNodeBlocker','controllerNodeSnapshot',
    'controllerLatencyBlocker','controllerLatencyResults','discardControllerLatency','renderControllerLatency','measureControllerLatency',
    'controllerNodeResult','controllerNodeSessionActive','renderControllerNode','requestControllerNode','openControllerNodeDialog'];
  vm.runInContext(helpers.map(fn).join('\n'), ctx);
  // Permit one synthetic TEST-NET-3 host in the isolated UI fixture only.
  const validIPv4 = ctx.controllerNodeIPv4;
  assert.equal(validIPv4('203.0.113.34'), false);
  ctx.controllerNodeIPv4 = host => host === '203.0.113.34' || validIPv4(host);
  return {
    state, agent, ctx, requests, restores, confirmations, timers, fields, results,
    lastMeasurement(value) { lastMeasurement = value; },
    detect: fields['[data-node-latency]'], message: fields['.node-latency-note'],
    submit: fields['[data-node-submit]'], status: fields['.node-switch-status'], options: fields['.node-switch-options'],
    refreshes: () => refreshes, confirm: value => { confirmed = value; },
    async open(data = snapshot()) {
      ctx.openControllerNodeDialog();
      requests.at(-1).resolve(data);
      await nextTurn();
    },
    select(value = target) {
      state.controllerNodeView.dialog.events.change({target: {name: 'controllerNodeTarget', value}});
    },
    async poll() {
      assert.equal(timers.size, 1);
      const [id, timer] = [...timers][0];
      timers.delete(id);
      assert.equal(timer.ms, 3000);
      timer.cb();
    },
  };
}

test('drawer uses the last observed node, keeps hostile strings as text and leaves non-detail views alone', () => {
  const {ctx, agent, state} = fixture();
  assert.doesNotMatch(ctx.deviceNetworkMarkup(agent, true), /node-0/);
  state.drawerNetworkAgentId = agent.id;
  assert.match(ctx.deviceNetworkMarkup(agent, true), /当前节点.*node-0\.example\.test/);
  assert.match(ctx.deviceNetworkMarkup(agent, true), /切换节点/);
  assert.doesNotMatch(ctx.deviceNetworkMarkup(agent), /data-controller-node-open|device-node/);
  agent.controller_node = '<img src=x>';
  const html = ctx.deviceNetworkMarkup(agent, true);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  agent.controller_node = null;
  agent.status = 'offline';
  state.user.role = 'viewer';
  assert.match(ctx.deviceNetworkMarkup(agent, true), /上次节点.*待心跳确认/);
  assert.doesNotMatch(ctx.deviceNetworkMarkup(agent, true), /切换节点/);
});

test('one detail eye controls the node, WAN and all LAN values without persisting them in hidden markup', () => {
  const {ctx, agent, state} = fixture();
  const html = readStatic('index.html');
  assert.equal((html.match(/id="drawerNetworkVisibility"/g)||[]).length,1);
  assert.match(html, /id="drawerNetworkVisibility"[^>]*aria-controls="drawerNetwork"[^>]*aria-pressed="false"/);
  state.fleetNodesVisible = true;
  Object.assign(agent,{public_ip:'203.0.113.5',local_ip_addresses:['192.0.2.4','2001:db8::5',null,' ']});
  const secrets = [agent.public_ip,agent.controller_node,...agent.local_ip_addresses.slice(0,2)];
  const concealed = ctx.deviceNetworkMarkup(agent,true);
  assert.equal((concealed.match(/class="is-masked"/g)||[]).length,3);
  for (const address of secrets) assert(!concealed.includes(address));
  state.drawerNetworkAgentId = agent.id;
  const revealed = ctx.deviceNetworkMarkup(agent,true);
  assert(!revealed.includes('is-masked'));
  assert(revealed.includes('192.0.2.4、2001:db8::5'));
  for (const address of secrets) assert(revealed.includes(address));
  assert.equal((revealed.match(/<button/g)||[]).length,1);
  assert.match(revealed,/data-controller-node-open/);
  assert.equal(state.fleetNodesVisible,true);
  for (const address of secrets) assert(!ctx.deviceNetworkMarkup({...agent,id:'different'},true).includes(address));
  state.drawerNetworkAgentId = null;
  assert.equal(ctx.deviceNetworkMarkup(agent,true),concealed);
});

test('detail network shows real missing states and escapes the fallback LAN and incoming strings',()=>{
  const {ctx,agent,state} = fixture();
  Object.assign(agent, {status:'offline',controller_node:null,public_ip:' ',local_ip_addresses:[]});
  const missing=ctx.deviceNetworkMarkup(agent,true);
  assert.equal((missing.match(/<strong>—<\/strong>/g)||[]).length,2);
  assert.match(missing,/上次节点.*待心跳确认/);
  assert.doesNotMatch(missing,/is-masked/);
  Object.assign(agent,{public_ip:'<iframe>',local_ip:'x" onmouseover="hidden',controller_node:'<img>'});
  assert.doesNotMatch(ctx.deviceNetworkMarkup(agent,true),/iframe|onmouseover|img/);
  state.drawerNetworkAgentId = agent.id;
  const safe=ctx.deviceNetworkMarkup(agent,true);
  assert.match(safe,/&lt;iframe&gt;/);
  assert.match(safe,/x&quot; onmouseover=&quot;hidden/);
  assert.match(safe,/&lt;img&gt;/);
  assert.doesNotMatch(safe,/<iframe|<img|title=/);
});

test('only controller-listed canonical HTTPS origins are selectable', () => {
  const {ctx} = fixture();
  assert.equal(ctx.controllerNodeSnapshot(snapshot()).nodes.length, 5);
  for (const url of ['https://127.0.0.1','https://[::1]','https://a.local','https://a.localhost','http://a.test',
    'https://a.test:443','https://u@a.test','https://a.test/path','https://a.test?a=b','https://a.test#x',
    'https://-a.test','https://a.test"><img src=x>']) {
    assert.equal(ctx.controllerNodeSnapshot(snapshot({nodes: [hosts[0], url]})), null, url);
  }
  for (const nodes of [[target], [target,target], Array.from({length:11},(_,i)=>'https://'+i+'.example.test')]) {
    assert.equal(ctx.controllerNodeSnapshot(snapshot({nodes})), null);
  }
  for (const record of [job('other'), job('pending', {id:'bad'}), job('pending', {url:'https://unknown.test'}), {}]) {
    assert.equal(ctx.controllerNodeSnapshot(snapshot({switch:record})), null);
  }
  const clean = ctx.controllerNodeSnapshot(snapshot({proof:'private',switch:job('failed',{reason:'private',proof:'private'})}));
  assert.doesNotMatch(JSON.stringify(clean), /private/);
});

test('mixed node lists accept public IPv4 and reject special use ranges, alternate encodings and embedded credentials', () => {
  const {ctx} = fixture();
  const data = ctx.controllerNodeSnapshot(snapshot({
    nodes: [hosts[0], ip+'/'], current: ip+'/', switch: job('succeeded', {url:ip+'/'}),
  }));
  assert.equal(data.current, ip);
  assert.equal(data.nodes[1], ip);
  assert.equal(data.switch.url, ip);
  assert.equal(ctx.controllerNodeSnapshot(snapshot({nodes:[ip,ip+'/']})), null);
  // Exercise both boundaries next to the reserved shared address space.
  for (const octet of [64 - 1, 127 + 1]) {
    assert(ctx.controllerNodeIPv4([100, octet, 0, 1].join('.')));
  }
  for (const host of [
    '0.0.0.0','0.1.2.3','10.0.0.1','100.64.0.1','100.127.255.255','127.0.0.1','169.254.2.3',
    '172.16.0.1','172.31.255.255','192.0.0.9','192.0.2.1','192.88.99.1','192.168.1.2',
    '198.18.0.1','198.19.255.255','198.51.100.5','203.0.113.1','224.0.0.1','239.0.0.1',
    '240.0.0.1','255.255.255.255','203.0.113.256','203.0.113.034','0203.0.113.34',
    '203.0.113.34.','203.0.113','203.34','3405803810','0xcb.0x00.0x71.0x22','203.0.113.0x',
    'app.123','app.0xff','[::ffff:203.0.113.34]','user@203.0.113.34','203.0.113.34:443',
    '203.0.113.34//','203.0.113.34/path','203.0.113.34?','203.0.113.34#',
  ]) {
    const url='https://'+host;
    assert.equal(ctx.controllerNodeSnapshot(snapshot({nodes:[hosts[0],url]})),null,url);
    assert.equal(ctx.controllerNodeSnapshot(snapshot({current:url})),null,url);
  }
});

test('legacy agents keep DNS changes while an unsupported IPv4 destination is disabled even on a forged submit', async () => {
  for (const [version, hasCapability] of [['0.8.66',false],['0.8.66',true],['0.8.67',false]]) {
    const f=fixture();
    f.agent.agent_version=version;
    if(hasCapability) f.agent.capabilities.push(ipv4);
    await f.open(snapshot({nodes:mixed}));
    assert.match(f.options.innerHTML,/203\.0\.113\.34" disabled>/);
    assert.match(f.fields['.node-switch-note'].textContent,/IPv4.*0\.8\.67/);
    assert.match(f.state.controllerNodeView.dialog.innerHTML,/aria-describedby="controllerNodeNote"/);
    f.select(ip);
    assert(f.submit.disabled);
    f.state.controllerNodeView.target=ip;
    await f.ctx.requestControllerNode(f.state.controllerNodeView,ip);
    assert.equal(f.requests.length,1);
    assert.equal(f.confirmations.length,0);
    f.select(target);
    assert(!f.submit.hidden && !f.submit.disabled);
    f.submit.events.click();
    assert.equal(f.requests[1].options.body.url,target);
    f.requests[1].resolve(snapshot({nodes:mixed,switch:job('failed')}));
    await nextTurn();
    f.state.controllerNodeView.dialog.close();
  }
});

test('an IPv4 source, or IPv4 as the only alternative, explains why a legacy agent is read-only', async () => {
  for(const current of [ip,hosts[0]]) {
    const f=fixture();
    f.agent.controller_node=current.slice(8);
    if(current===ip) {
      f.agent.capabilities=[];
      assert.match(f.ctx.deviceNetworkMarkup(f.agent,true),/查看节点/);
    }
    await f.open(snapshot({current,nodes:[hosts[0],ip],supported:current!==ip}));
    assert.match(f.fields['.node-switch-note'].textContent,/IPv4.*0\.8\.67/);
    assert(f.submit.hidden && f.submit.disabled);
    assert.equal((f.options.innerHTML.match(/ disabled>/g)||[]).length,2);
    const view=f.state.controllerNodeView;
    view.target=current===ip?hosts[0]:ip;
    await f.ctx.requestControllerNode(view,view.target);
    assert.equal(f.requests.length,1);
  }
});

test('current IPv4 agent can switch to or from a public IP only after confirming the chosen origin', async () => {
  for (const [from,to] of [[hosts[0],ip],[ip,hosts[0]]]) {
    const f=fixture();
    f.agent.agent_version='0.8.67';
    f.agent.capabilities.push(ipv4);
    f.agent.controller_node=from.slice(8);
    await f.open(snapshot({current:from,nodes:mixed}));
    assert.match(f.options.innerHTML,/IPv4/);
    assert.equal((f.options.innerHTML.match(/ disabled>/g)||[]).length,1);
    assert(f.submit.disabled);
    f.select(to);
    assert(!f.submit.hidden && !f.submit.disabled);
    f.submit.events.click();
    assert(f.confirmations[0].includes(from) && f.confirmations[0].includes(to));
    assert.equal(JSON.stringify(f.requests[1].options.body),JSON.stringify({url:to}));
    f.requests[1].resolve(snapshot({nodes:mixed,current:from,switch:job('pending',{url:to})}));
    await nextTurn();
    await f.poll();
    f.requests[2].resolve(snapshot({nodes:mixed,current:to,switch:job('succeeded',{url:to})}));
    await nextTurn();
    assert.match(f.status.className,/success/);
    assert(f.status.textContent.includes(to.slice(8)));
    assert.equal(f.refreshes(),1);
  }
});

test('IPv4 gating reacts to a fresh capability report and rechecks it during confirmation', async () => {
  const f=fixture();
  await f.open(snapshot({nodes:mixed}));
  f.agent.agent_version='0.8.67';
  f.agent.capabilities.push(ipv4);
  f.state.controllerNodeView.sync();
  assert.equal(f.requests.length,2);
  f.requests[1].resolve(snapshot({nodes:mixed}));await nextTurn();
  f.select(ip);
  assert(!f.submit.disabled);
  f.ctx.window.confirm=()=>{f.agent.capabilities.pop();return true;};
  f.submit.events.click();
  assert.equal(f.requests.length,2);
  assert(f.requests.every(r=>!r.options.method));
});

test('viewer, operator, old, offline, missing capability, busy and invalid origin states cannot post', async () => {
  for (const [mutate, data] of [
    [f=>{f.state.user.role='viewer';}], [f=>{f.state.user.role='operator';}],
    [f=>{f.agent.status='offline';}], [f=>{f.agent.agent_version='0.8.65';}],
    [f=>{f.agent.agent_version='0.8.66-beta';}], [f=>{f.agent.agent_version='0.8.066';}],
    [f=>{f.agent.capabilities=[];}], [f=>{f.agent.controller_node=null;}],
    [f=>{f.state.commands=[{agent_id:f.agent.id,status:'running'}];}],
    [f=>{f.state.agentUpdates=[{agent_id:f.agent.id,status:'activating'}];}],
    [()=>{},snapshot({supported:false})], [()=>{},snapshot({online:false})], [()=>{},snapshot({nodes:[]})],
    [()=>{},snapshot({current:null})], [()=>{},snapshot({current:'https://not-listed.example.test'})],
    [()=>{},snapshot({current:hosts[1]})], [()=>{},snapshot({switch:job('pending')})],
  ]) {
    const f=fixture(); mutate(f); await f.open(data);
    assert(f.submit.hidden && f.submit.disabled);
    assert.equal((f.options.innerHTML.match(/ disabled>/g)||[]).length, data?.nodes.length ?? 5);
    f.state.controllerNodeView.target=target;
    await f.ctx.requestControllerNode(f.state.controllerNodeView,target);
    assert.equal(f.requests.length,1);
    assert.equal(f.confirmations.length,0);
    f.state.controllerNodeView.dialog.close();
    assert.equal(f.timers.size,0);
  }
});

test('one confirmed target sends one POST, pending polling confirms the same id and observed host', async () => {
  const f=fixture();await f.open();
  const view=f.state.controllerNodeView;
  assert.equal(f.requests[0].path,'/api/agents/demo%2Fone/controller-node');
  assert.equal(f.requests[0].options.cache,'no-store');
  assert(f.submit.disabled);
  assert.doesNotMatch(view.dialog.innerHTML, /<b>Demo/);
  assert.equal((f.options.innerHTML.match(/type="radio"/g)||[]).length,5);
  assert.match(f.options.innerHTML,/node-0\.example\.test" disabled/);
  assert.doesNotMatch(f.options.innerHTML,/ checked/);
  f.select(hosts[0]);assert(f.submit.disabled);
  f.select('https://outside.example.test');assert(f.submit.disabled);
  f.select();assert(!f.submit.disabled);
  f.confirm(false); f.submit.events.click();
  assert.equal(f.requests.length,1);
  assert(f.confirmations[0].includes(f.agent.id) && f.confirmations[0].includes(target) && f.confirmations[0].includes(hosts[0]));
  f.confirm(true);f.submit.events.click();f.submit.events.click();
  assert.equal(f.requests.length,2);
  const req=f.requests[1];
  assert.equal(req.options.method,'POST');
  assert.equal(req.path,f.requests[0].path);
  assert.equal(JSON.stringify(req.options.body),JSON.stringify({url:target}));
  req.resolve(snapshot({switch:job('pending')}));await nextTurn();
  assert.match(f.status.className,/waiting/);
  assert(f.submit.disabled);
  await f.poll();
  assert.equal(f.requests[2].options.method,undefined);
  f.requests[2].resolve(snapshot({current:target,switch:job('succeeded')}));await nextTurn();
  assert.match(f.status.className,/success/);
  assert.equal(f.refreshes(),1);
  assert.equal(f.timers.size,0);
  f.agent.controller_node='node-3.example.test';view.sync();
  f.requests[3].resolve(snapshot({current:target,switch:job('succeeded')}));await nextTurn();
  f.agent.controller_node='node-0.example.test';view.sync();
  f.requests[4].resolve(snapshot({switch:job('failed',{reason:'persist'})}));await nextTurn();
  assert.match(f.status.className,/error/);
  assert.match(f.status.textContent,/保存/);
  assert.equal(f.submit.hidden,false);
});

test('acknowledgement from another switch or another node cannot imply success', async () => {
  for (const reply of [snapshot({current:target,switch:job('succeeded',{id:'b'.repeat(32)})}),
    snapshot({current:target,switch:job('succeeded',{url:hosts[1]})}), snapshot({switch:job('succeeded')}),
    snapshot({current:target,online:false,switch:job('succeeded')}), snapshot({switch:null})]) {
    const f=fixture();await f.open(snapshot({switch:job('pending')}));
    await f.poll();f.requests.at(-1).resolve(reply);await nextTurn();
    assert.doesNotMatch(f.status.className,/success/);
    assert.equal(f.timers.size,0);
  }
});

test('failed or expired attempts do not loop or replay; retry requires a new selection', async () => {
  for (const entry of [job('failed',{reason:'heartbeat'}),job('failed',{reason:'probe'}),job('failed',{reason:'invalid'}),job('expired')]) {
    const f=fixture();await f.open(snapshot({switch:job('pending')}));
    await f.poll();f.requests.at(-1).resolve(snapshot({switch:entry}));await nextTurn();
    assert.match(f.status.className,/error/);
    assert.equal(f.timers.size,0);
    assert(f.submit.disabled && !f.submit.hidden);
    f.select();
    assert(!f.submit.disabled);
    assert.equal(f.requests.length,2);
  }
});

test('POST rejection and transport errors are explicit and cannot trigger an automatic resubmission', async () => {
  for (const status of [403,409,422,undefined]) {
    const f=fixture();await f.open();f.select();f.submit.events.click();
    f.requests[1].reject(Object.assign(new Error('private detail'),{status}));await nextTurn();
    assert.equal(f.requests.length,2);assert.equal(f.timers.size,0);
    assert(f.submit.hidden && f.submit.disabled);
    assert.match(f.status.className,/error/);
    assert.doesNotMatch(f.status.textContent,/private detail/);
    f.fields['[data-node-refresh]'].events.click();
    f.requests[2].resolve(snapshot());await nextTurn();
    assert(!f.submit.hidden && f.submit.disabled);
  }
});

test('poll failures retry GET only; closing cancels the timer and active request', async () => {
  const f=fixture();await f.open(snapshot({switch:job('pending')}));
  await f.poll();f.requests.at(-1).reject(new Error('network'));await nextTurn();
  assert.match(f.status.className,/error/);
  await f.poll();
  const current=f.requests.at(-1);
  f.state.controllerNodeView.dialog.close();
  assert.equal(f.state.controllerNodeView,null);
  assert(current.options.signal.aborted);
  current.resolve(snapshot({current:target,switch:job('succeeded')}));await nextTurn();
  assert.equal(f.refreshes(),0);assert.equal(f.timers.size,0);
  assert(f.requests.every(r=>!r.options.method));
});

test('a missing heartbeat stops automatic polling after the grace period, leaving manual refresh available', async () => {
  const f=fixture();await f.open(snapshot({switch:job('pending')}));
  f.state.controllerNodeView.deadline=Date.now()-1;
  await f.poll();
  f.requests.at(-1).resolve(snapshot({switch:job('pending')}));await nextTurn();
  assert.equal(f.timers.size,0);
  assert.match(f.status.textContent,/暂未确认/);
  assert(f.submit.hidden && f.submit.disabled);
  f.fields['[data-node-refresh]'].events.click();
  f.requests.at(-1).resolve(snapshot({switch:job('expired')}));await nextTurn();
  assert.match(f.status.textContent,/已过期/);
  assert(!f.submit.hidden && f.submit.disabled);
  assert(f.requests.every(r=>!r.options.method));
});

test('late responses cannot enter another login, another drawer or another device', async () => {
  for (const change of [f=>f.state.authEpoch++,f=>{f.state.token='other';},f=>{f.state.selectedAgent={id:'different'};},
    f=>{f.state.selectedAgent=null;},f=>{f.state.controllerNodeView=null;}]) {
    const f=fixture();await f.open();f.select();f.submit.events.click();
    change(f);
    f.requests.at(-1).resolve(snapshot({switch:job('pending')}));await nextTurn();
    assert.equal(f.timers.size,0);
    assert.equal(f.refreshes(),0);
    assert.doesNotMatch(f.status.className,/success/);
  }
});

function latencyFixture() {
  const f = fixture();
  f.agent.agent_version = '0.8.68';
  f.agent.capabilities.push(ipv4, latency);
  return f;
}

const round = (status='pending', results=[], id='b'.repeat(32)) => ({id, status, results});
const sample = url => ({url, ms: 25, error: null});

test('detection requires a click, posts exactly once, polls with GET and preserves the selected node', async () => {
  const f = latencyFixture();
  await f.open(snapshot({nodes:mixed}));
  const view = f.state.controllerNodeView;
  assert.match(view.dialog.innerHTML, /检测延迟/);
  assert(!f.detect.disabled);
  f.select(ip);
  view.sync();
  assert.equal(f.requests.length, 1);
  assert.equal(f.timers.size, 0);
  const markup = f.options.innerHTML;
  f.detect.events.click();
  f.detect.events.click();
  assert(f.detect.disabled && f.submit.disabled);
  assert(f.fields['[data-node-refresh]'].disabled);
  f.submit.events.click();
  assert.equal(f.confirmations.length, 0);
  assert.equal(f.requests.length, 2);
  const post = f.requests[1];
  assert.equal(post.path, '/api/agents/demo%2Fone/controller-node/latency');
  assert.equal(post.options.method, 'POST');
  assert.equal(JSON.stringify(post.options.body), '{}');
  assert.equal(post.options.cache, 'no-store');
  assert.equal(post.options.redirect, 'error');
  post.resolve(round());
  await nextTurn();
  view.sync();
  await f.poll();
  f.requests[2].reject(new Error('temporary'));
  await nextTurn();
  await f.poll();
  assert.equal(f.requests.length,4);
  for (const req of f.requests.slice(2)) {
    assert.equal(req.path,post.path);
    assert.equal(req.options.method,undefined);
    assert.equal(req.options.body,undefined);
  }
  f.requests[3].resolve(round('succeeded', [
    {url:ip,ms:null,error:'timeout'}, {url:target,ms:60000,error:null}, {url:hosts[0],ms:0,error:null},
  ]));
  await nextTurn();
  assert.equal(f.timers.size,0);
  assert.equal(f.options.innerHTML,markup);
  assert.equal(view.target,ip);
  assert(!f.submit.disabled && !f.detect.disabled);
  assert.deepEqual(f.results.map(x=>x.textContent),['0 ms','超时','60000 ms']);
  assert.match(f.message.textContent,/2\/3/);
  view.sync();
  assert.equal(f.requests.length,4);
  assert.equal(f.refreshes(),0);
  assert.equal(f.agent.controller_node,'node-0.example.test');
  f.detect.events.click();
  assert(f.results.every(x=>x.textContent==='检测中'));
  assert.equal(f.requests.length,5);
  f.requests[4].resolve(round('succeeded',mixed.map(sample),'c'.repeat(32)));
  await nextTurn();
  assert(f.results.every(x=>x.textContent==='25 ms'));
  assert.equal(f.timers.size,0);
});

test('only a compatible online device and an administrator can request a measurement', async () => {
  for (const [mutate, data] of [
    [f=>{f.state.user.role='viewer';}],[f=>{f.state.user.role='operator';}],
    [f=>{f.agent.status='offline';}], [f=>{f.agent.agent_version='0.8.67';}],
    [f=>{f.agent.agent_version='0.8.68-rc';}], [f=>{f.agent.capabilities.pop();}],
    [f=>{f.state.commands=[{agent_id:f.agent.id,status:'running'}];}],
    [f=>{f.state.agentUpdates=[{agent_id:f.agent.id,status:'activating'}];}],
    [()=>{},snapshot({nodes:[]})],[()=>{},snapshot({online:false})],
    [()=>{},snapshot({current:null})],[()=>{},snapshot({current:'https://retired.example.test'})],
    [()=>{},snapshot({switch:job('pending')})],
  ]) {
    const f=latencyFixture();mutate(f);await f.open(data);
    assert(f.detect.disabled);
    f.detect.events.click();
    assert.equal(f.requests.length,1);
    f.state.controllerNodeView.dialog.close();
    assert.equal(f.timers.size,0);
  }
  const legacy=fixture();
  await legacy.open();
  assert.match(legacy.message.textContent,/0\.8\.68/);
  legacy.select();
  assert(!legacy.submit.disabled);
  legacy.agent.agent_version='0.8.68';
  legacy.agent.capabilities.push(latency);
  legacy.state.controllerNodeView.sync();
  assert(!legacy.detect.disabled);
  assert.equal(legacy.requests.length,1);
});

test('result rows require exact trusted origins, a full unique set, and bounded values or known error codes', async () => {
  const f=latencyFixture();
  const validate=f.ctx.controllerLatencyResults;
  const all=hosts.map((url,i)=>({url,ms:null,error:['timeout','tls','connect','invalid','http'][i]}));
  const values=validate(all,hosts);
  assert.deepEqual(hosts.map(h=>values.get(h).label),['超时','TLS 失败','连接失败','响应异常','HTTP 错误']);
  assert.equal(validate(all.slice(0,4),hosts),null);
  assert.equal(validate([...all,all[0]],hosts),null);
  for (const item of [
    null,{},sample(hosts[1]),sample('https://unlisted.example.test'),sample('<img src=x>'),
    ...[-1,60001,1.25,Infinity,NaN,'1',true,null,undefined].map(ms=>({url:hosts[0],ms,error:null})),
    {url:hosts[0],ms:5,error:'tls'}, {url:hosts[0],ms:null,error:'<img>'}, {url:hosts[0],ms:null,error:'constructor'},
  ]) assert.equal(validate([item,...all.slice(1)],hosts),null);
});

test('expired, stale or malformed measurement responses never show values or start another round', async () => {
  for (const response of [round('expired'),round('succeeded',hosts.map(sample),'c'.repeat(32)),
    round('succeeded',hosts.slice(0,3).map(sample)),round('pending',[sample(target)]),
    round('idle',[],null),round('failed'),round('succeeded',hosts.map(sample),'bad')]) {
    const f=latencyFixture();await f.open();f.detect.events.click();
    f.requests[1].resolve(round());await nextTurn();
    await f.poll();f.requests[2].resolve(response);await nextTurn();
    assert(f.results.every(x=>x.hidden));
    assert.equal(f.timers.size,0);
    assert.equal(f.requests.length,3);
    assert(!f.detect.disabled);
    assert.match(f.message.textContent,/过期|超时|未确认|不符/);
  }
  const f=latencyFixture();await f.open();
  f.detect.events.click();f.requests[1].resolve(round());await nextTurn();
  f.state.controllerNodeView.latency.deadline=Date.now()-1;await f.poll();
  assert.equal(f.requests.length,2);
  assert.match(f.message.textContent,/超时/);
  assert(!f.detect.disabled);
  assert.equal(f.timers.size,0);
});

test('transport failures, rate limits and conflicts never repeat a detection POST', async () => {
  for (const [status,expected] of [[403,/权限/],[409,/任务/],[429,/频繁/],[500,/未确认/],[undefined,/未确认/]]) {
    const f=latencyFixture();await f.open();
    f.detect.events.click();
    f.requests[1].reject({status});await nextTurn();
    assert.equal(f.requests.length,2);
    assert.equal(f.timers.size,0);
    assert(!f.detect.disabled);
    assert.match(f.message.textContent,expected);
    assert(f.results.every(x=>x.hidden));
  }
});

test('closing or changing devices, origin, login or client capability cancels or ignores stale latency responses', async () => {
  for (const change of [
    f=>f.state.controllerNodeView.dialog.close(), f=>f.state.authEpoch++, f=>{f.state.token='other';},
    f=>{f.state.selectedAgent={id:'different'};}, f=>{f.state.selectedAgent=null;},
    f=>{f.agent.capabilities.pop();f.state.controllerNodeView.sync();},
    f=>{f.agent.controller_node='changed.example.test';f.state.controllerNodeView.sync();},
    f=>{f.state.controllerNodeView.data.nodes=[target,ip];f.state.controllerNodeView.sync();},
  ]) {
    const f=latencyFixture();await f.open();f.detect.events.click();
    f.requests[1].resolve(round());await nextTurn();
    await f.poll();const read=f.requests[2];
    change(f);read.resolve(round('succeeded',hosts.map(sample)));await nextTurn();
    assert(!f.results.some(x=>x.textContent.includes('ms')));
    assert.equal(f.timers.size,0);
    assert.equal(f.requests.filter(r=>r.options.method==='POST').length,1);
  }
  const f=latencyFixture();await f.open();f.detect.events.click();
  f.requests[1].resolve(round());await nextTurn();
  f.state.controllerNodeView.dialog.close();
  assert(f.requests[1].options.signal.aborted);
  assert.equal(f.timers.size,0);
});

test('reopening a measurement resumes the same id with GET only during an ordinary command', async () => {
  const f = latencyFixture();
  await f.open();
  assert.equal(f.restores.length, 1);
  f.detect.events.click();
  f.requests[1].resolve(round());
  await nextTurn();
  f.state.controllerNodeView.dialog.close();
  f.state.commands = [{agent_id: f.agent.id, status:'running'}];
  f.lastMeasurement(round());
  await f.open();
  assert.equal(f.restores.length, 2);
  for (const read of f.restores) {
    assert.equal(read.path, '/api/agents/demo%2Fone/controller-node/latency');
    assert.equal(read.options.body, undefined);
    assert.equal(read.options.method, undefined);
  }
  assert.equal(f.state.controllerNodeView.latency.id, round().id);
  assert(f.detect.disabled);
  f.detect.events.click();
  f.state.controllerNodeView.sync();
  await f.poll();
  const read = f.requests.at(-1);
  assert.equal(read.options.method, undefined);
  read.resolve(round('succeeded', hosts.map(sample)));
  await nextTurn();
  assert(f.results.every(x=>x.textContent === '25 ms'));
  assert(f.detect.disabled);
  f.state.commands = [];
  f.state.controllerNodeView.sync();
  assert(!f.detect.disabled);
  assert(f.results.every(x=>x.textContent === '25 ms'));
  assert.equal(f.requests.filter(x=>x.options.method==='POST').length,1);
});

test('the last completed measurement is labelled as historical without issuing commands', async () => {
  const f = latencyFixture();
  f.lastMeasurement(round('succeeded', hosts.map(sample)));
  await f.open();
  assert.match(f.message.textContent,/上次检测/);
  assert(f.results.every(x=>x.textContent === '25 ms'));
  f.lastMeasurement(round('idle', [], null));
  f.fields['[data-node-refresh]'].events.click();
  f.requests.at(-1).resolve(snapshot());
  await nextTurn();
  assert(f.results.every(x=>x.hidden));
  assert(f.requests.every(req=>!req.options.method));
  assert.equal(f.restores.length, 2);
});

test('a queued command cancels an undispatched measurement without a second POST', async () => {
  const f = latencyFixture();
  await f.open();
  f.detect.events.click();
  f.requests[1].resolve(round());
  await nextTurn();
  f.state.commands = [{agent_id: f.agent.id, status: 'queued'}];
  f.state.controllerNodeView.sync();
  await f.poll();
  f.requests.at(-1).resolve(round('expired'));
  await nextTurn();
  assert.match(f.message.textContent,/其他操作取消/);
  assert(f.detect.disabled);
  assert.equal(f.timers.size, 0);
  assert.equal(f.requests.filter(req=>req.options.method==='POST').length,1);
});
