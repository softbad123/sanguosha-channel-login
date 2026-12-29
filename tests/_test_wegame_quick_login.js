'use strict';

const assert = require('assert').strict;
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync('三国杀多渠道登录.user.js', 'utf8');

function extract(name) {
  const match = new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{').exec(source);
  assert(match, name);
  let depth = 0;
  for (let i = match.index + match[0].length - 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(match.index, i + 1);
  }
  throw new Error(name);
}

function node() {
  return {children: [], classList: {toggle() {}}, setAttribute() {},
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; }};
}

const qq = {id: 'wegame-qq', kind: 'direct', provider: 'qq', label: 'QQ 扫码登录'};
const wx = {id: 'wegame-wx', kind: 'direct', provider: 'wx', label: '微信扫码登录'};
const CHANNEL = {id: 'wegame', name: 'WeGame', loginOptions: [qq, wx]};
const first = {id: 'wegame:one', channelId: 'wegame', alias: '主号', lastLoginOption: wx.id};
const second = {id: 'wegame:two', channelId: 'wegame', roleName: '小号', lastLoginProvider: 'qq'};
const other = {id: 'yyb:other', channelId: 'yyb'};
const profiles = [other, first, second];
const stored = new Set();
const calls = [];
const statuses = [];
const view = node();
let live = [], failure = '', lastView;
const api = {
  hasSession(provider, id) {
    assert(!id.startsWith('yyb:'), 'read another channel');
    return stored.has(provider + ':' + id);
  },
  subscribe() { return () => {}; },
  async resume(options) {
    calls.push(['resume', options.provider, options.profileId, options.exactProvider, options.saveSession]);
    if (failure) throw Object.assign(new Error(failure), {code: failure, stage: 'sgs_grant'});
    return true;
  },
  async enter() { calls.push(['enter']); }
};
const noop = () => {};
const context = {
  CHANNEL, AbortController, Error, document: {createElement: node},
  loginOptionButtons: [qq, wx].map(option => ({option, button: node()})),
  accounts: {live: () => live, get: id => profiles.find(p => p.id === id), label: p => p.alias || p.roleName},
  profileChannel: () => CHANNEL, isBrowserChannel: true,
  instanceId: 'here', activePhases: ['connected', 'loading', 'authorizing'],
  currentProfileId: null, expectedProfileId: null, consumedLaunch: false,
  entryError: false, active: null, shortLoginTime: () => '', renderStatus: noop, stateText: '选择登录方式。',
  directApi: () => api, waitDirectApi: async () => api, directErrorText: e => e.code,
  renderAccounts: () => context.wegameQuickLogin.render(profiles),
  requestExistingWindow: () => calls.push(['focus']), findOwnedWindow: () => null,
  beginOption: (opt, opts) => calls.push(['scan', opt.provider, opts.profileId]),
  bindProfileToCurrentWindow: p => { context.expectedProfileId = p.id; return true; },
  saveLoginInfoEnabled: () => false, randomId: () => 'test', isGamePage: () => false,
  busy: () => context.renderAccounts(), status: text => statuses.push(text),
  beginDiagnosticFlow: noop, markDiagnosticStage: noop, setLoginPanelCollapsed: noop,
  showPanel: noop, revealLoginOptions: noop, hideQRDialog: noop, updateAccountHeading: noop,
  rememberLoginMetadata: noop, markGameLoginSession: noop, notifySavedLoginEntry: noop,
  cancellationError: () => false, reportFeedbackError: noop
};
vm.createContext(context);
vm.runInContext(['directProvider', 'preferredLoginOption', 'savedLoginProvider', 'wegameChoices',
  'createWeGameQuickLogin', 'openAccountWindow', 'startAccountInCurrentWindow', 'wegameRestoreFailure',
  'beginSavedLogin'].map(extract).join('\n'), context);
const quick = context.wegameQuickLogin = context.createWeGameQuickLogin(view, tab => { lastView = tab; });
const [info, action] = view.children[0].children;
const [, label, picker] = info.children;

(async () => {
  quick.render(profiles);
  assert(!quick.visible(), 'display records are not sessions');
  assert.equal(context.loginOptionButtons[0].button.textContent, qq.label);
  stored.add('qq:' + second.id);
  quick.render(profiles);
  assert(quick.visible() && picker.hidden);
  assert.equal(action.textContent, '一键登录');
  assert.equal(label.textContent, '小号 · QQ');
  assert(!calls.length, 'render must not sign in');
  const initial = action.onclick();
  assert(action.disabled && picker.disabled);
  await action.onclick();
  await initial;
  assert.deepEqual(calls.splice(0), [['resume', 'qq', second.id, true, false], ['enter']]);

  stored.add('wx:' + first.id);
  stored.add('qq:' + first.id);
  quick.render(profiles);
  assert.equal(picker.selectedIndex, 2, 'a background refresh must not switch the shown account');
  assert.deepEqual(picker.children.map(item => item.textContent), ['微信 · 主号', 'QQ · 主号', 'QQ · 小号']);
  picker.selectedIndex = 0;
  picker.onchange();
  failure = 'REQUEST_TIMEOUT';
  await action.onclick();
  assert.equal(action.textContent, '一键登录');
  assert.deepEqual(calls.splice(0), [['resume', 'wx', first.id, true, false]]);
  failure = 'ACCOUNT_MISMATCH';
  await action.onclick();
  assert.equal(action.textContent, '一键登录');
  assert.match(statuses.at(-1), /不一致/);
  failure = 'SAVED_SESSION_EXPIRED';
  await action.onclick();
  assert.equal(lastView, 'login');
  assert.match(statuses.at(-1), /微信.*重新扫码/);
  assert.equal(action.textContent, '重新扫码');
  assert.deepEqual(calls.splice(0), Array(2).fill(['resume', 'wx', first.id, true, false]));
  await action.onclick();
  assert.deepEqual(calls.splice(0), [['scan', 'wx', first.id]]);

  picker.selectedIndex = 1;
  picker.onchange();
  assert.equal(action.textContent, '一键登录', 'expiry applies to the exact provider only');
  live = [{phase: 'connected', instance: 'other'}];
  quick.render(profiles);
  assert.equal(action.textContent, '返回已有窗口');
  await action.onclick();
  assert.deepEqual(calls.splice(0), [['focus']]);
  live = [];
  await action.onclick();
  assert(!calls.length, 'a disappearing window must not turn a focus click into a login');
  assert.equal(action.textContent, '一键登录');
  stored.delete('qq:' + first.id);
  await action.onclick();
  assert(!calls.length, 'stale choice must not log in as another account or provider');
  stored.clear();
  quick.render(profiles);
  assert(!quick.visible());
  console.log('WeGame quick login, retry, explicit scan, account isolation and window guard passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
