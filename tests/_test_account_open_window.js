'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('三国杀多渠道登录.user.js', 'utf8');

function extract(name) {
  const match = new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{').exec(source);
  if (!match) throw new Error(name + ' not found');
  const start = match.index;
  const body = start + match[0].length - 1;
  let depth = 0;
  for (let index = body; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(name + ' is incomplete');
}

function run(phase, consumedLaunch) {
  const profile = {id: 'vivo:210381106232', channelId: 'vivo'};
  const calls = {started: 0, opened: 0};
  const statuses = [];
  const context = {
    isBrowserChannel: true,
    CHANNEL: {id: 'vivo', name: 'Vivo', shortName: 'Vivo', reason: ''},
    accounts: {get: () => profile, live: () => []},
    selectedProfileChannelId: 'vivo',
    currentProfileId: profile.id,
    expectedProfileId: profile.id,
    consumedLaunch,
    accountPhase: phase,
    active: null,
    showPanel: () => {},
    status: text => statuses.push(String(text)),
    preferredLoginOption: () => ({}),
    switchChannel: () => {},
    startAccountInCurrentWindow: () => { calls.started += 1; return true; },
    openNewAccountWindow: () => { calls.opened += 1; },
    prepareCurrentWindowForNewAccount: () => {},
    findOwnedWindow: () => null,
    focusOwnedWindow: () => {},
    requestExistingWindow: () => {},
    saveLoginInfo: () => true
  };
  vm.createContext(context);
  vm.runInContext(extract('openAccountWindow') + '\nthis.openAccountWindow = openAccountWindow;', context);
  context.openAccountWindow(profile);
  return {calls, statuses};
}

for (const phase of ['waiting', 'loading', 'failed', 'disconnected']) {
  const result = run(phase, true);
  assert.strictEqual(result.calls.started, 1,
    phase + ' account did not retry saved login from the account manager');
  assert(!result.statuses.includes('这里就是该账号当前的游戏窗口。'),
    phase + ' account was incorrectly treated as an active game window');
}

const connected = run('connected', true);
assert.strictEqual(connected.calls.started, 0,
  'a connected account started a duplicate saved-login flow');
assert(connected.statuses.includes('这里就是该账号当前的游戏窗口。'),
  'connected account did not explain that the current window is already active');

const fresh = run('connected', false);
assert.strictEqual(fresh.calls.started, 1,
  'an explicitly selected account could not start saved login in the current window');

async function runChildShortcut({provider = 'oppo', code, gamePage = false, hasProviderKey = true}) {
  const profile = {id: provider + ':sub:second', channelId: provider,
    providerKey: hasProviderKey ? 'second' : ''};
  const calls = [];
  const context = {
    CHANNEL: {id: provider, loginOptions: provider === 'oppo' ? [{id: 'oppo-web', label: 'OPPO 官方网页登录', kind: 'direct', mode: 'browser'}]
      : [{id: 'vivo-qr', label: 'Vivo 扫码登录', kind: 'direct'}]},
    AbortController,
    active: null, isBrowserChannel: true, entryError: false,
    bindProfileToCurrentWindow: candidate => candidate.id === profile.id,
    savedLoginProvider: () => provider,
    preferredLoginOption: () => ({id: 'web'}),
    randomId: () => 'token', beginDiagnosticFlow: () => 'trace',
    busy() {}, status: message => { if (message.startsWith('请点击')) calls.push(['prompt', message]); }, markDiagnosticStage() {}, saveLoginInfoEnabled: () => true,
    waitDirectApi: async () => ({
      subscribe: () => () => {},
      resume: async selection => {
        calls.push(['resume', selection.profileId]);
        if (code) throw Object.assign(new Error(code), {code});
        return true;
      },
      enter: () => calls.push(['enter'])
    }),
    accounts: {label: () => '小号'},
    rememberLoginMetadata() {}, markGameLoginSession() {}, updateAccountHeading() {}, renderAccounts() {},
    notifySavedLoginEntry() {}, cancellationError: () => false, directErrorText: () => '',
    setLoginPanelCollapsed() {}, revealLoginOptions() {}, directProvider: () => provider,
    hideQRDialog() {}, directApi: () => ({cancel: () => calls.push(['cleanup'])}),
    isGamePage: () => gamePage,
    beginDirect: (option, selection) => {
      assert.strictEqual(context.active, null, 'saved attempt must be cleaned up before reauthorization');
      calls.push(['authorize', option.id, selection.profileId]);
    },
    PENDING_ACCOUNT_KEY: 'pending', sessionStorage: {setItem: (_key, data) => calls.push(['pending', JSON.parse(data).id])},
    LOGIN_PAGE: 'fixture:login', location: {assign: url => calls.push(['navigate', url])}
  };
  vm.createContext(context);
  vm.runInContext(extract('beginSavedLogin') + '\nthis.beginSavedLogin = beginSavedLogin;', context);
  await context.beginSavedLogin(profile, {force: true});
  return calls;
}

(async () => {
  assert.deepStrictEqual(await runChildShortcut({}), [['resume', 'oppo:sub:second'], ['enter']]);
  assert.deepStrictEqual(await runChildShortcut({code: 'SAVED_SESSION_NOT_FOUND'}),
    [['resume', 'oppo:sub:second'], ['cleanup'], ['prompt', '请点击「OPPO 官方网页登录」验证所选游戏账号：小号。']]);
  assert.deepStrictEqual(await runChildShortcut({provider: 'vivo', code: 'SAVED_SESSION_NOT_FOUND'}),
    [['resume', 'vivo:sub:second'], ['cleanup'], ['authorize', 'vivo-qr', 'vivo:sub:second']]);
  assert.deepStrictEqual(await runChildShortcut({provider: 'vivo', code: 'SAVED_SESSION_EXPIRED', gamePage: true}),
    [['resume', 'vivo:sub:second'], ['cleanup'], ['pending', 'vivo:sub:second'], ['navigate', 'fixture:login']]);
  assert.deepStrictEqual(await runChildShortcut({hasProviderKey: false, code: 'SAVED_SESSION_NOT_FOUND'}),
    [['resume', 'oppo:sub:second'], ['cleanup']]);
  assert.deepStrictEqual(await runChildShortcut({code: 'OTHER_TAB_ACTIVE'}),
    [['resume', 'oppo:sub:second'], ['cleanup']]);
  console.log(JSON.stringify({ok: true, retryPhases: ['waiting', 'loading', 'failed', 'disconnected'],
    connectedGuard: true, explicitSelection: true, exactChildShortcut: true}, null, 2));
})().catch(error => { console.error(error); process.exit(1); });
