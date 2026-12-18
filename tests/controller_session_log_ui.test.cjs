'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {deferred, functionLoader, nextTurn, readStatic} = require('./helpers/controller_ui.cjs');
const fn = functionLoader(readStatic());

test('live log badges and tabs group an unrecognized device role with ordinary miner output', () => {
  const session = {previousBySource: new Map(), lines: [], dropped: 0, activeTab: 'all'};
  const tabs = {}, output = {};
  const ctx = vm.createContext({
    state: {liveMinerLog: session},
    $: selector => ({'#liveMinerLogTabs': tabs, '#liveMinerLogOutput': output}[selector]),
    minerLogLineKind: () => ({name: 'info', label: 'INFO'}),
  });
  vm.runInContext(['escapeHtml', 'liveMinerLogOverlap', 'appendLiveMinerLogSnapshot',
    'liveMinerLogRoleLabel', 'liveMinerLogHighlight', 'liveMinerLogLineMarkup',
    'minerLogErrorMarkup', 'renderLiveMinerLogs'].map(fn).join('\n'), ctx);
  ctx.appendLiveMinerLogSnapshot(session, {logs: [
    {role: 'primary', source: 'p', lines: ['normal']},
    {role: 'new role "v2"', source: 'q', lines: ['extra stream']},
  ]});
  ctx.renderLiveMinerLogs();
  assert.deepEqual([...tabs.innerHTML.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]), ['all', 'primary', 'legacy']);
  assert.match(output.innerHTML, /miner-live-role is-legacy/);
  assert.match(output.innerHTML, /extra stream/);
  assert.doesNotMatch(tabs.innerHTML + output.innerHTML, /new role/);
  session.activeTab = 'legacy';
  ctx.renderLiveMinerLogs();
  assert.match(output.innerHTML, /extra stream/);
  assert.doesNotMatch(output.innerHTML, /normal/);
});

for (const changeSession of [false, true]) {
  for (const responseType of ['archive', 'unauthorized', 'network failure']) {
    test(`release download handles ${responseType} in the ${changeSession ? 'replaced' : 'original'} session`, async () => {
      const response = deferred(), body = deferred(), requested = deferred();
      const state = {authEpoch: 1, token: 'old', agentReleases: [{id:'pkg', version:'0.8.60', platform:'linux'}]};
      const events = [], button = {isConnected: true};
      const ctx = vm.createContext({
        state, fetch() {return response.promise;},
        URL: {createObjectURL() {return 'blob:test';}, revokeObjectURL() {}},
        document: {createElement() {return {click() {events.push('download');}, remove() {}};}, body: {append() {}}},
        setTimeout() {}, toast() {events.push('notice');}, logout() {events.push('logout');},
      });
      vm.runInContext(fn('downloadAgentRelease'), ctx);
      const flight = ctx.downloadAgentRelease('pkg', button);
      if (responseType !== 'network failure') {
        const read = () => {requested.resolve(); return body.promise;};
        response.resolve({ok: responseType === 'archive', status: responseType === 'archive' ? 200 : 401,
          blob: read, json: read});
        await requested.promise;
      }
      if (changeSession) {state.authEpoch++; state.token = 'new';}
      if (responseType === 'network failure') response.reject(new Error('Offline'));
      else body.resolve(responseType === 'archive' ? {} : {detail:'Expired'});
      await flight;
      const expected = responseType === 'archive' ? ['download','notice'] :
        responseType === 'unauthorized' ? ['logout','notice'] : ['notice'];
      assert.deepEqual(events, changeSession ? [] : expected);
      assert.equal(button.disabled, false);
    });
  }
}

for (const scenario of ['success', 'me503', 'agents503', 'changed']) {
  test('restoring a console session handles ' + scenario, async () => {
    const me = deferred(), state = {token: 'saved', authEpoch: 0, user: null};
    const events = [];
    const ctx = vm.createContext({
      state, document: {addEventListener() {}}, bindEvents() {}, setInterval() {},
      $: () => ({}), $$: () => [], loadWorkloadPreferences() {}, loadWorkloadOwners() {}, roleLabel: role => role,
      showPage() {}, refreshAll: async () => scenario !== 'agents503',
      loginView(show) {events.push(show ? 'login' : 'app');},
      logout() {events.push('logout'); state.token = '';},
      window: {rigpilotRecovery() {events.push('retry');}},
      api(path) {events.push(path); return me.promise;},
    });
    vm.runInContext(['enterApp', 'boot'].map(fn).join('\n'),ctx);
    const boot = ctx.boot();
    if (scenario === 'changed') {
      state.token = 'replacement';
      state.authEpoch++;
      state.user = {username: 'new'};
    }
    if (scenario === 'me503') me.reject(Object.assign(new Error('offline'), {status:503}));
    else me.resolve({username: 'restored', role: 'viewer'});
    await boot;
    const result = scenario === 'changed' ? [] : [scenario === 'success' ? 'app' : 'retry'];
    assert.deepEqual(events, ['/api/auth/me', ...result]);
    assert.equal(state.token, scenario === 'changed' ? 'replacement' : 'saved');
    if (scenario === 'changed') assert.equal(state.user.username, 'new');
  });
}

function publicLogin(saved = '', staticStatus = 503) {
  const store = new Map(), calls = [], locationEvents = [], fields = new Map(), reply = deferred();
  if (saved) store.set('rigpilot_token', saved);
  function node(name) {
    if (!fields.has(name)) fields.set(name, {
      hidden: name === 'sessionPanel', events:{}, value:'', textContent:'',
      setAttribute(){}, focus(){}, querySelector: node, classList:{add(){}},
      addEventListener(event, listener) {this.events[event] = listener;},
    });
    return fields.get(name);
  }
  const ctx = vm.createContext({
    document: {getElementById: node, querySelector: node, documentElement: {dataset:{}}},
    window: {setTimeout, clearTimeout, addEventListener(){}}, AbortController,
    location: {replace(url){locationEvents.push(url);}, reload(){locationEvents.push('reload');}},
    sessionStorage: {getItem: key => store.get(key) || null,
      setItem: (key, value) => store.set(key, value), removeItem:key => store.delete(key)},
    async fetch(path, options) {
      calls.push({path, options});
      if (path === '/api/auth/logout') return reply.promise;
      if (path === '/api/auth/login') return {ok:true, text:async () => '{"token":"issued"}'};
      return {ok:false,status:staticStatus};
    },
  });
  vm.runInContext(readStatic('login.js'),ctx);
  return {store, calls, node, reply, locationEvents, leave: ctx.window.rigpilotLeaveSession};
}

test('temporary asset failure retains newly issued and restored tokens, retry does not re-submit credentials', async () => {
  for (const saved of ['', 'restored']) {
    const h = publicLogin(saved);
    h.node('username').value = 'admin';
    h.node('password').value = 'synthetic';
    h.node('loginForm').events.submit({preventDefault(){}});
    h.node('loginForm').events.submit({preventDefault(){}});
    await nextTurn();
    assert.equal(h.node('password').value, '');
    assert.equal(h.node('sessionPanel').hidden, false);
    assert.equal(h.store.get('rigpilot_token'), saved || 'issued');
    h.node('retryConsole').events.click();
    assert.deepEqual(h.locationEvents, ['reload']);
    assert.equal(h.calls.filter(x=>x.options.method==='POST').length,saved ? 0 : 1);
    assert(h.calls.filter(x=>x.path.startsWith('/static/')).every(x=>x.options.headers.Authorization==='Bearer '+(saved||'issued')));
  }
});

test('an invalid saved session returns to the login form without a logout request', async () => {
  const h = publicLogin('expired',401);
  await nextTurn();
  assert.equal(h.store.size,0);
  assert.equal(h.node('sessionPanel').hidden,true);
  assert.match(h.node('loginError').textContent,/登录已失效/);
  assert(!h.calls.some(x=>x.options.method==='POST'));
});

for (const outcome of ['ok', 'unauthorized', 'unconfirmed', 'network', 'replaced']) {
  test('explicit logout is a single authenticated request and clears only the original session, ' + outcome, async () => {
    const h = publicLogin('issued');
    await nextTurn();
    h.node('exitConsole').events.click();
    h.node('exitConsole').events.click();
    const posts = h.calls.filter(x=>x.options.method==='POST');
    assert.equal(posts.length,1);
    assert.equal(posts[0].path,'/api/auth/logout');
    assert.equal(posts[0].options.headers.Authorization,'Bearer issued');
    assert.equal(posts[0].options.body,undefined);
    assert(!h.store.has('rigpilot_token'));
    if (outcome==='replaced') h.store.set('rigpilot_token','other');
    if (outcome==='network') h.reply.reject(new Error('network'));
    else if (outcome==='unauthorized') h.reply.resolve({ok:false,status:401});
    else h.reply.resolve({ok:true,text:async()=>JSON.stringify({status:outcome})});
    await nextTurn();
    if (outcome==='replaced') {
      assert.equal(h.store.get('rigpilot_token'),'other');
      assert.deepEqual(h.locationEvents,[]);
    } else {
      const confirmed = ['ok','unauthorized'].includes(outcome);
      assert.equal(h.store.get('rigpilot_login_notice'),confirmed?'signedOut':'unconfirmed');
      assert.deepEqual(h.locationEvents,['/']);
      if (!confirmed) assert.match(h.node('sessionMessage').textContent,/服务器注销未确认/);
    }
  });
}

test('password change and expired sessions preserve the notice without a second logout', async () => {
  for (const message of ['changed','pending','expired']) {
    const h = publicLogin();
    h.store.set('rigpilot_token', 'old');
    await h.leave(message, 'old');
    assert.equal(h.calls.length,0);
    assert.equal(h.store.get('rigpilot_login_notice'),message);
    assert.deepEqual(h.locationEvents,['/']);
  }
});
