// 无头浏览器自动化能力插件（QuickJS）：把 browser.session.* / browser.page.* 宿主动作
// 组合成面向调用的高层 API：run 执行一串步骤，status 查看会话，close 关闭会话。

var STEP_ACTIONS = {
  goto: 'browser.page.goto',
  evaluate: 'browser.page.evaluate',
  waitFor: 'browser.page.wait_for',
  click: 'browser.page.click',
  fill: 'browser.page.fill',
  content: 'browser.page.content',
  screenshot: 'browser.page.screenshot',
  cookies: 'browser.page.cookies',
  network: 'browser.page.network'
};

function failure(code, message) {
  return { ok: false, code: code, message: message };
}

function copyParams(step, sessionId) {
  var params = { sessionId: sessionId };
  if (!step || typeof step !== 'object') {
    return params;
  }
  var keys = Object.keys(step);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (key === 'action' || key === 'sessionId') {
      continue;
    }
    params[key] = step[key];
  }
  return params;
}

globalThis.pluginActions = {
  async run(params) {
    params = params || {};
    var keepSession = params.keepSession === true;
    var sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    var openedHere = false;
    if (!sessionId) {
      if (typeof params.url !== 'string' || !params.url) {
        return failure('invalid_params', '需要 url 或已有 sessionId');
      }
      var openParams = { url: params.url };
      if (params.viewportWidth != null) {
        openParams.viewportWidth = params.viewportWidth;
      }
      if (params.viewportHeight != null) {
        openParams.viewportHeight = params.viewportHeight;
      }
      if (typeof params.userAgent === 'string' && params.userAgent) {
        openParams.userAgent = params.userAgent;
      }
      if (Array.isArray(params.cookies)) {
        openParams.cookies = params.cookies;
      }
      if (typeof params.ephemeral === 'boolean') {
        openParams.ephemeral = params.ephemeral;
      }
      var opened = await plugin.call('browser.session.open', openParams);
      if (!opened.ok) {
        return opened;
      }
      sessionId = opened.state.sessionId;
      openedHere = true;
    }

    var steps = Array.isArray(params.steps) ? params.steps : [];
    var results = [];
    var failed = null;
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      var action = step && typeof step.action === 'string' ? step.action : '';
      var actionId = STEP_ACTIONS[action];
      if (!actionId) {
        failed = failure('invalid_params', '未知步骤动作：' + action);
        break;
      }
      var result = await plugin.call(actionId, copyParams(step, sessionId));
      results.push({ action: action, ok: result.ok, state: result.state || {}, code: result.code || '' });
      if (!result.ok) {
        failed = result;
        break;
      }
    }

    var autoClose = openedHere ? params.close !== false : params.close === true;
    if (autoClose && !keepSession) {
      await plugin.call('browser.session.close', { sessionId: sessionId });
      sessionId = '';
    }

    if (failed) {
      return {
        ok: false,
        code: failed.code || 'step_failed',
        message: failed.message || '自动化步骤执行失败',
        state: {
          sessionId: sessionId,
          results: results,
          failedStep: results.length - 1
        }
      };
    }
    return {
      state: {
        sessionId: sessionId,
        results: results,
        stepCount: results.length
      }
    };
  },

  async status(params) {
    var listed = await plugin.call('browser.session.list', {});
    if (!listed.ok) {
      return listed;
    }
    return { state: listed.state };
  },

  async close(params) {
    params = params || {};
    if (typeof params.sessionId !== 'string' || !params.sessionId) {
      return failure('invalid_params', '缺少 sessionId');
    }
    var closed = await plugin.call('browser.session.close', { sessionId: params.sessionId });
    if (!closed.ok) {
      return closed;
    }
    return { state: closed.state };
  }
};
