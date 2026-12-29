import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createBrowserHost,
  createPluginHarness,
} from '../../_testkit/index.mjs';

const PLUGIN_DIR = new URL('../', import.meta.url);

async function openHarness(options = {}) {
  const browser = createBrowserHost(options);
  const harness = await createPluginHarness({
    pluginDir: PLUGIN_DIR,
    hostActions: browser.actions,
  });
  return { harness, browser };
}

test('load 读取浏览器状态与引擎能力', async () => {
  const { harness } = await openHarness();
  const result = await harness.dispatchAction('load', {});
  assert.equal(result.ok, true);
  assert.equal(result.state.opened, false);
  assert.equal(result.state.engine, 'CEF');
  assert.equal(result.state.cefAvailable, true);
  assert.equal(harness.state.lastError, '');
  assert.deepEqual(harness.unsupportedHostCalls, []);
});

test('go 为裸域名补全 https 并在未打开时调用 browser.open', async () => {
  const { harness, browser } = await openHarness();
  const result = await harness.dispatchAction('go', { url: 'example.com' });
  assert.equal(result.ok, true);
  assert.equal(result.state.opened, true);
  assert.equal(result.state.url, 'https://example.com');
  assert.equal(result.form.url, 'https://example.com');
  assert.equal(browser.state().url, 'https://example.com');
  assert.equal(
    harness.hostCalls.some((call) => call.action === 'browser.open'),
    true,
  );
});

test('已打开时 go 走 navigate 而不是重复 open', async () => {
  const { harness, browser } = await openHarness();
  await harness.dispatchAction('go', { url: 'https://first.example' });
  browser.setHistory({ back: true, forward: true });
  const result = await harness.dispatchAction('go', {
    url: 'https://second.example/path',
  });
  assert.equal(result.ok, true);
  assert.equal(browser.state().url, 'https://second.example/path');
  const navigates = harness.hostCalls.filter(
    (call) => call.action === 'browser.navigate',
  );
  assert.equal(navigates.length, 1);
  assert.equal(navigates[0].params.url, 'https://second.example/path');
});

test('go 拒绝非法协议地址且不调用宿主', async () => {
  const { harness } = await openHarness();
  const result = await harness.dispatchAction('go', {
    url: 'javascript:alert(1)',
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'invalid_url');
  assert.equal(harness.hostCalls.length, 0);
});

test('back / forward / reload 通过 browser.history 执行并刷新状态', async () => {
  const { harness, browser } = await openHarness();
  await harness.dispatchAction('go', { url: 'https://example.com' });
  browser.setHistory({ back: true, forward: false });

  const back = await harness.dispatchAction('back', {});
  assert.equal(back.ok, true);
  assert.equal(back.state.canGoBack, true);

  const reload = await harness.dispatchAction('reload', {});
  assert.equal(reload.ok, true);
  assert.equal(reload.state.isLoading, true);

  const historyCalls = harness.hostCalls
    .filter((call) => call.action === 'browser.history')
    .map((call) => call.params.op);
  assert.deepEqual(historyCalls, ['back', 'reload']);
});

test('close 重置打开状态与导航标记', async () => {
  const { harness, browser } = await openHarness();
  await harness.dispatchAction('go', { url: 'https://example.com' });
  const result = await harness.dispatchAction('close', {});
  assert.equal(result.ok, true);
  assert.equal(result.state.opened, false);
  assert.equal(result.state.isLoading, false);
  assert.equal(browser.state().opened, false);
});

test('on_event 处理 state / error / closed 事件', async () => {
  const { harness } = await openHarness();
  const stateEvent = await harness.dispatchAction('on_event', {
    event: {
      name: 'state',
      data: {
        url: 'https://page.example',
        title: '页面标题',
        isLoading: false,
        canGoBack: true,
        canGoForward: false,
      },
    },
  });
  assert.equal(stateEvent.state.opened, true);
  assert.equal(stateEvent.state.url, 'https://page.example');
  assert.equal(stateEvent.state.title, '页面标题');
  assert.equal(stateEvent.form.url, 'https://page.example');

  const errorEvent = await harness.dispatchAction('on_event', {
    event: { name: 'error', data: { errorText: '网络断开' } },
  });
  assert.equal(errorEvent.state.isLoading, false);
  assert.equal(errorEvent.state.lastError, '网络断开');

  const closedEvent = await harness.dispatchAction('on_event', {
    event: { name: 'closed' },
  });
  assert.equal(closedEvent.state.opened, false);
  assert.equal(closedEvent.state.canGoBack, false);
});
