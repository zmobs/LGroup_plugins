import assert from 'node:assert/strict';
import test from 'node:test';

import { createPluginHarness } from '../../_testkit/index.mjs';

const PLUGIN_DIR = new URL('../', import.meta.url);

function createFixture(options = {}) {
  const calls = [];
  const hostActions = {
    'qr.generate': (params) => {
      calls.push({ action: 'qr.generate', params });
      if (options.failGenerate) {
        return {
          ok: false,
          code: 'qr_failed',
          message: '二维码生成失败',
          state: {},
          form: {},
        };
      }
      return {
        ok: true,
        state: {
          qrImage: 'data:image/png;base64,AA==',
          qrText: params.text,
        },
        form: {},
      };
    },
    'qr.save': (params) => {
      calls.push({ action: 'qr.save', params });
      return {
        ok: true,
        state: {},
        form: {},
        toast: options.failSave ? undefined : '已保存二维码图片',
        message: options.failSave ? '保存被取消' : undefined,
        code: options.failSave ? 'cancelled' : undefined,
      };
    },
  };
  return { calls, hostActions };
}

async function openHarness(options = {}) {
  const fixture = createFixture(options);
  const harness = await createPluginHarness({
    pluginDir: PLUGIN_DIR,
    hostActions: fixture.hostActions,
  });
  return { harness, ...fixture };
}

test('generate 空文本直接拒绝且不调用宿主', async () => {
  const { harness, calls } = await openHarness();
  const result = await harness.dispatchAction('generate', { text: '   ' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'empty_text');
  assert.deepEqual(calls, []);
  assert.deepEqual(harness.unsupportedHostCalls, []);
});

test('generate 调用 qr.generate 并把二维码写回 state', async () => {
  const { harness, calls } = await openHarness();
  const result = await harness.dispatchAction('generate', {
    text: 'https://example.com',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    { action: 'qr.generate', params: { text: 'https://example.com' } },
  ]);
  assert.equal(harness.state.qrText, 'https://example.com');
  assert.equal(harness.state.qrImage, 'data:image/png;base64,AA==');
});

test('generate 透传宿主失败结果', async () => {
  const { harness } = await openHarness({ failGenerate: true });
  const result = await harness.dispatchAction('generate', { text: 'abc' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'qr_failed');
  assert.equal(result.message, '二维码生成失败');
});

test('save 调用 qr.save 并透传 toast / 取消信息', async () => {
  const { harness, calls } = await openHarness();
  const saved = await harness.dispatchAction('save', { text: 'abc' });
  assert.equal(saved.ok, true);
  assert.equal(saved.toast, '已保存二维码图片');
  assert.equal(harness.lastToast, '已保存二维码图片');
  assert.deepEqual(calls, [
    { action: 'qr.save', params: { text: 'abc' } },
  ]);

  const cancelledFixture = createFixture({ failSave: true });
  const cancelledHarness = await createPluginHarness({
    pluginDir: PLUGIN_DIR,
    hostActions: cancelledFixture.hostActions,
  });
  const cancelled = await cancelledHarness.dispatchAction('save', { text: 'abc' });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.message, '保存被取消');
  assert.equal(cancelled.code, 'cancelled');
});
