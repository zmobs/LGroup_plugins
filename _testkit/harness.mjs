import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { UI_TYPES } from './ui_types.mjs';

function toPath(value) {
  if (value instanceof URL) {
    return fileURLToPath(value);
  }
  return String(value);
}

export function clone(value) {
  if (value === undefined || value === null) {
    return value;
  }
  return JSON.parse(JSON.stringify(value));
}

function buildUi(uiTypes) {
  const ui = {
    node(type, props, children) {
      return makeNode(type, props, children);
    },
    action(action, params) {
      return { action: String(action), params: params || {} };
    },
  };
  for (const type of uiTypes) {
    ui[type] = (props, children) => makeNode(type, props, children);
  }
  return Object.freeze(ui);
}

function makeNode(type, props, children) {
  const source = props || {};
  const node = { type: String(type) };
  for (const key of Object.keys(source)) {
    node[key] = source[key];
  }
  if (children && children.length) {
    node.children = children;
  }
  return node;
}

export function resolvePath(path, context = {}) {
  const segments = String(path || '').trim().split('.');
  if (!segments.length || !segments[0]) {
    return undefined;
  }
  let current;
  switch (segments[0]) {
    case 'state':
      current = context.state;
      break;
    case 'form':
      current = context.form;
      break;
    case 'env':
      current = context.env;
      break;
    case 'item':
      current = context.item;
      break;
    default:
      return undefined;
  }
  for (const segment of segments.slice(1)) {
    if (current && typeof current === 'object' && segment in current) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

const TEMPLATE_PATTERN = /\{\{([^{}]*)\}\}/g;

function stringify(value) {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

export function resolveTemplate(input, context) {
  if (typeof input !== 'string') {
    return input;
  }
  const matches = [...input.matchAll(TEMPLATE_PATTERN)];
  if (!matches.length) {
    return input;
  }
  if (
    matches.length === 1 &&
    matches[0].index === 0 &&
    matches[0][0].length === input.length
  ) {
    return resolvePath(matches[0][1].trim(), context);
  }
  let cursor = 0;
  let output = '';
  for (const match of matches) {
    output += input.slice(cursor, match.index);
    output += stringify(resolvePath(match[1].trim(), context));
    cursor = match.index + match[0].length;
  }
  output += input.slice(cursor);
  return output;
}

export function resolveValue(value, context) {
  if (typeof value === 'string') {
    return resolveTemplate(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => resolveValue(entry, context));
  }
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = resolveValue(entry, context);
    }
    return result;
  }
  return value;
}

function validateTree(node, uiTypes, trail = 'root') {
  if (!node || typeof node !== 'object') {
    throw new Error(`render 在 ${trail} 返回了非对象节点`);
  }
  if (typeof node.type !== 'string' || !uiTypes.includes(node.type)) {
    throw new Error(`render 在 ${trail} 使用了未知组件类型：${node.type}`);
  }
  if (node.children !== undefined && !Array.isArray(node.children)) {
    throw new Error(`render 在 ${trail} 的 children 不是数组`);
  }
  const children = node.children || [];
  for (let index = 0; index < children.length; index += 1) {
    validateTree(children[index], uiTypes, `${trail}.children[${index}]`);
  }
}

export async function createPluginHarness(options = {}) {
  const pluginDir = toPath(options.pluginDir);
  const manifest = JSON.parse(
    readFileSync(join(pluginDir, 'manifest.json'), 'utf8'),
  );
  const entryPath =
    options.entry || (manifest.runtime && manifest.runtime.entry) || 'main.js';
  const source =
    options.source ?? readFileSync(join(pluginDir, entryPath), 'utf8');
  const uiTypes = options.uiTypes ? [...options.uiTypes] : [...UI_TYPES];
  const hostActions = options.hostActions || {};
  const hostCalls = [];
  const unsupportedHostCalls = [];
  const storage = new Map(
    Object.entries(clone(options.storage) || {}).map(([k, v]) => [k, clone(v)]),
  );
  const logs = [];

  const api = {
    pluginId: manifest.id,
    manifest,
    source,
    uiTypes,
    state: {},
    form: {},
    env: {
      pane: 'main',
      viewportClass: 'md',
      sizeClass: 'md',
      brightness: 'light',
      ...(options.env || {}),
    },
    meta: { pluginId: manifest.id, ...(options.meta || {}) },
    hostCalls,
    unsupportedHostCalls,
    storage,
    logs,
    lastToast: null,
    error: null,
    events: {},
    eventCount: 0,
  };

  const plugin = Object.freeze({
    call(action, params) {
      const id = String(action);
      const args = clone(params || {});
      hostCalls.push({ action: id, params: args });
      const handler = hostActions[id];
      if (typeof handler !== 'function') {
        unsupportedHostCalls.push(id);
        return Promise.resolve({
          ok: false,
          code: 'unsupported_test_action',
          message: `测试未提供宿主动作 ${id}`,
          state: {},
          form: {},
        });
      }
      return Promise.resolve()
        .then(() =>
          handler(args, {
            harness: api,
            emitEvent(eventSource, payload) {
              return api.emitEvent(eventSource, payload);
            },
          }),
        )
        .then((result) => {
          if (result && typeof result === 'object') {
            return result;
          }
          return { ok: false, message: '宿主动作未返回结果', state: {}, form: {} };
        });
    },
    storage: Object.freeze({
      get(key) {
        const value = storage.get(String(key));
        return Promise.resolve(value === undefined ? null : clone(value));
      },
      set(key, value) {
        storage.set(String(key), clone(value));
        return Promise.resolve({ ok: true });
      },
      remove(key) {
        storage.delete(String(key));
        return Promise.resolve({ ok: true });
      },
    }),
    network: Object.freeze({
      get() {
        return Promise.resolve({
          ok: false,
          code: 'unsupported_test_action',
          message: '测试未提供网络 mock',
        });
      },
      post() {
        return Promise.resolve({
          ok: false,
          code: 'unsupported_test_action',
          message: '测试未提供网络 mock',
        });
      },
    }),
    vision: Object.freeze({
      get() {
        return Promise.resolve({ ok: false, code: 'unsupported_test_action' });
      },
    }),
    notify(title, body) {
      logs.push({ type: 'notify', title: String(title), body: String(body) });
      return Promise.resolve({ ok: true });
    },
    log(level, message) {
      logs.push({ type: 'log', level: String(level), message: String(message) });
      return Promise.resolve({ ok: true });
    },
    report(progress) {
      logs.push({ type: 'report', progress: clone(progress) });
      return Promise.resolve({ ok: true });
    },
    cancelled() {
      return Promise.resolve(false);
    },
  });

  const sandbox = {
    plugin,
    ui: buildUi(uiTypes),
    console: {
      log: (...args) => logs.push({ type: 'console', args }),
      info: (...args) => logs.push({ type: 'console', args }),
      warn: (...args) => logs.push({ type: 'console', args }),
      error: (...args) => logs.push({ type: 'console', args }),
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {
    filename: `${manifest.id}/${entryPath}`,
    timeout: options.timeoutMs ?? 5000,
  });

  function context() {
    return {
      state: clone(api.state) || {},
      form: clone(api.form) || {},
      env: clone(api.env) || {},
      meta: clone(api.meta) || { pluginId: manifest.id },
    };
  }

  function applyResult(result) {
    if (!result || typeof result !== 'object') {
      return result;
    }
    if (result.ok === undefined) {
      result.ok = true;
    }
    if (result.state && typeof result.state === 'object') {
      Object.assign(api.state, clone(result.state));
    }
    if (result.form && typeof result.form === 'object') {
      Object.assign(api.form, clone(result.form));
    }
    if (typeof result.toast === 'string' && result.toast) {
      api.lastToast = result.toast;
    }
    if (!result.ok) {
      api.error =
        typeof result.message === 'string' && result.message
          ? result.message
          : result.code || '动作执行失败';
    } else {
      api.error = null;
    }
    return result;
  }

  function requirePluginUi() {
    const pluginUi = sandbox.pluginUi;
    if (!pluginUi || typeof pluginUi !== 'object') {
      throw new Error('main.js 没有定义 globalThis.pluginUi');
    }
    return pluginUi;
  }

  Object.assign(api, {
    async onLoad() {
      const pluginUi = requirePluginUi();
      if (typeof pluginUi.onLoad !== 'function') {
        return null;
      }
      const result = await pluginUi.onLoad(context());
      return applyResult(result);
    },
    async render(contextOverride = {}) {
      const pluginUi = requirePluginUi();
      if (typeof pluginUi.render !== 'function') {
        throw new Error('main.js 没有定义 pluginUi.render');
      }
      const ctx = context();
      if (contextOverride.env) {
        ctx.env = { ...ctx.env, ...clone(contextOverride.env) };
      }
      if (contextOverride.state) {
        ctx.state = { ...ctx.state, ...clone(contextOverride.state) };
      }
      if (contextOverride.form) {
        ctx.form = { ...ctx.form, ...clone(contextOverride.form) };
      }
      if (contextOverride.meta) {
        ctx.meta = { ...ctx.meta, ...clone(contextOverride.meta) };
      }
      const tree = await pluginUi.render(ctx);
      validateTree(tree, uiTypes);
      return clone(tree);
    },
    async dispatchAction(action, params = {}) {
      const handlers = sandbox.pluginActions || {};
      const handler = handlers[action];
      if (typeof handler !== 'function') {
        throw new Error(`pluginActions 未实现动作：${action}`);
      }
      const result = await handler(clone(params) || {});
      return applyResult(result);
    },
    async dispatchActionRef(actionRef, options = {}) {
      if (!actionRef || typeof actionRef !== 'object') {
        throw new Error('动作引用无效');
      }
      const ctx = { ...context(), item: options.item };
      const resolved = resolveValue(actionRef.params || {}, ctx);
      const params =
        resolved && typeof resolved === 'object' ? resolved : {};
      return api.dispatchAction(actionRef.action, params);
    },
    async emitEvent(subscriptionOrSource, payload) {
      const pluginUi = requirePluginUi();
      const subscriptions = Array.isArray(pluginUi.subscriptions)
        ? pluginUi.subscriptions
        : [];
      const subscription = subscriptions.find(
        (entry) =>
          entry.id === subscriptionOrSource ||
          entry.source === subscriptionOrSource,
      );
      if (!subscription) {
        throw new Error(`未找到事件订阅：${subscriptionOrSource}`);
      }
      const envelope = {
        source: subscription.source,
        name: payload && payload.name ? payload.name : 'status',
        channel: subscription.channel || null,
        data: clone(payload) || {},
      };
      api.events[subscription.id] = envelope;
      api.state.events = clone(api.events);
      api.state.lastEvent = clone(envelope);
      api.eventCount += 1;
      api.state.eventCount = api.eventCount;
      const onEvent = subscription.onEvent;
      if (!onEvent || typeof onEvent.action !== 'string') {
        return null;
      }
      const ctx = { ...context(), item: undefined };
      const resolved = resolveValue(onEvent.params || {}, ctx);
      const params = resolved && typeof resolved === 'object' ? resolved : {};
      params.event = clone(envelope);
      return api.dispatchAction(onEvent.action, params);
    },
    async tap(node, options = {}) {
      const key = options.actionKey || 'onTap';
      if (!node || !node[key]) {
        throw new Error(`节点没有 ${key} 动作`);
      }
      return api.dispatchActionRef(node[key], { item: options.item });
    },
    setForm(bind, value) {
      const path = String(bind || '').trim();
      if (!path.startsWith('form.')) {
        throw new Error(`setForm 只支持 form.* 绑定：${bind}`);
      }
      const parts = path.slice('form.'.length).split('.');
      let target = api.form;
      for (let index = 0; index < parts.length - 1; index += 1) {
        const key = parts[index];
        if (!target[key] || typeof target[key] !== 'object') {
          target[key] = {};
        }
        target = target[key];
      }
      target[parts[parts.length - 1]] = clone(value);
    },
  });

  Object.defineProperties(api, {
    pluginActions: {
      enumerable: true,
      get() {
        return sandbox.pluginActions || {};
      },
    },
    pluginUi: {
      enumerable: true,
      get() {
        return requirePluginUi();
      },
    },
  });

  return api;
}
