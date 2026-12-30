// 浏览器插件的包内逻辑（QuickJS）。
//
// 网页展示与导航由宿主内置浏览器（CEF 前置组件）完成；这里负责整理地址、
// 路由浏览器宿主动作，并把 browser.session 事件源推送的状态写回页面。
function normalizeUrl(raw) {
  var text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) {
    return '';
  }
  if (/^https?:\/\//i.test(text)) {
    return text;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
    return '';
  }
  return 'https://' + text;
}

function stateFrom(result) {
  var s = result && result.state ? result.state : {};
  return {
    opened: s.opened === true,
    url: typeof s.url === 'string' ? s.url : '',
    title: typeof s.title === 'string' ? s.title : '',
    isLoading: s.isLoading === true,
    canGoBack: s.canGoBack === true,
    canGoForward: s.canGoForward === true
  };
}

async function openOrNavigate(url) {
  var current = await plugin.call('browser.state', {});
  if (current.ok && current.state && current.state.opened === true) {
    var navigated = await plugin.call('browser.navigate', { url: url });
    if (navigated.ok || navigated.code !== 'browser_not_open') {
      return navigated;
    }
  }
  return await plugin.call('browser.open', {
    url: url,
    title: 'LGroup 浏览器',
    engine: 'auto'
  });
}

globalThis.pluginActions = {
  async load(params) {
    var status = await plugin.call('browser.status', {});
    var snapshot = await plugin.call('browser.state', {});
    var state = stateFrom(snapshot);
    state.engine = status && status.state && status.state.engine
      ? status.state.engine
      : '';
    state.cefAvailable = status && status.state
      ? status.state.cefAvailable === true
      : false;
    state.lastError = '';
    return { state: state };
  },

  async go(params) {
    var url = normalizeUrl(params.url);
    if (!url) {
      return {
        ok: false,
        code: 'invalid_url',
        message: '请输入合法的 http/https 地址'
      };
    }
    var result = await openOrNavigate(url);
    if (!result.ok) {
      return { ok: false, code: result.code, message: result.message };
    }
    return {
      state: {
        opened: true,
        url: url,
        isLoading: true,
        lastError: ''
      },
      form: { url: url }
    };
  },

  async back(params) {
    return await runHistory('back');
  },

  async forward(params) {
    return await runHistory('forward');
  },

  async reload(params) {
    return await runHistory('reload');
  },

  async refresh(params) {
    var snapshot = await plugin.call('browser.state', {});
    if (!snapshot.ok) {
      return { ok: false, code: snapshot.code, message: snapshot.message };
    }
    return { state: stateFrom(snapshot) };
  },

  async close(params) {
    var result = await plugin.call('browser.close', {});
    if (!result.ok) {
      return { ok: false, code: result.code, message: result.message };
    }
    return {
      state: {
        opened: false,
        isLoading: false,
        canGoBack: false,
        canGoForward: false
      }
    };
  },

  async on_event(params) {
    var event = params && params.event ? params.event : {};
    var name = typeof event.name === 'string' ? event.name : '';
    var data = event.data && typeof event.data === 'object' ? event.data : {};
    if (name === 'closed') {
      return {
        state: {
          opened: false,
          isLoading: false,
          canGoBack: false,
          canGoForward: false
        }
      };
    }
    if (name === 'error') {
      return {
        state: {
          isLoading: false,
          lastError: typeof data.errorText === 'string' && data.errorText
            ? data.errorText
            : '页面加载失败'
        }
      };
    }
    if (name !== 'state') {
      return {};
    }
    var url = typeof data.url === 'string' ? data.url : '';
    var result = {
      state: {
        opened: true,
        url: url,
        title: typeof data.title === 'string' ? data.title : '',
        isLoading: data.isLoading === true,
        canGoBack: data.canGoBack === true,
        canGoForward: data.canGoForward === true,
        lastError: ''
      }
    };
    if (url) {
      result.form = { url: url };
    }
    return result;
  }
};

async function runHistory(op) {
  var result = await plugin.call('browser.history', { op: op });
  if (!result.ok) {
    return { ok: false, code: result.code, message: result.message };
  }
  var snapshot = await plugin.call('browser.state', {});
  return { state: stateFrom(snapshot) };
}
