// 「服务」插件的脚本 UI：通过 SSH 管理远端 server-manager 托管的 Go + SQLite 应用。
// 连接配置与 PEM 私钥都保存在个人数据（保险箱）里，归属本插件；脚本自身不读写文件、
// 不执行命令，只通过 vault.* / server_manager.* 宿主动作协作。

function optMap(entry) {
  const map = {};
  const list = entry && Array.isArray(entry.options) ? entry.options : [];
  list.forEach(function (item) {
    if (item && typeof item.key === 'string') {
      map[item.key] = item.value == null ? '' : String(item.value);
    }
  });
  return map;
}

function normalizeServer(entry) {
  const opts = optMap(entry);
  const host = String(opts.host || entry.website || '').trim();
  const user = String(opts.user || entry.username || '').trim();
  const portValue = parseInt(opts.port || '22', 10);
  const port = isNaN(portValue) ? 22 : portValue;
  const keys = Array.isArray(entry.optionKeys) ? entry.optionKeys : [];
  return {
    id: entry.id,
    name: String(entry.title || (user + '@' + host)),
    host: host,
    user: user,
    port: port,
    endpoint: user + '@' + host + ':' + port,
    remoteBinary: opts.remoteBinary || '/usr/local/bin/server-manager',
    knownHostsFile: opts.knownHostsFile || '',
    identityFile: opts.identityFile || '',
    hasPrivateKey: keys.indexOf('privateKey') >= 0
  };
}

function normalizeApps(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const result = [];
  list.forEach(function (row) {
    if (!row || typeof row !== 'object') {
      return;
    }
    result.push({
      id: String(row.id || ''),
      name: String(row.name || ''),
      currentVersion: String(row.currentVersion || ''),
      manifestVersion: String(row.manifestVersion || ''),
      unit: String(row.unit || '')
    });
  });
  return result;
}

function normalizeEnvItems(raw) {
  const map = raw && typeof raw === 'object' ? raw : {};
  const keys = Object.keys(map).sort();
  const items = [];
  keys.forEach(function (key) {
    const value = map[key];
    items.push({
      label: key,
      value: value === null || value === undefined ? '' : String(value)
    });
  });
  return items;
}

function extractLogs(result) {
  const data = result && result.data;
  if (data && typeof data === 'object' && typeof data.output === 'string') {
    return data.output;
  }
  if (typeof data === 'string') {
    return data;
  }
  try {
    return JSON.stringify(result || {}, null, 2);
  } catch (e) {
    return String(result);
  }
}

function truncate(text, max) {
  const value = String(text || '');
  return value.length > max ? value.slice(0, max) + '\n…（已截断）' : value;
}

function pickId(servers, preferred) {
  if (preferred === null || preferred === undefined) {
    return servers.length ? servers[0].id : null;
  }
  for (let i = 0; i < servers.length; i++) {
    if (servers[i].id === preferred) {
      return preferred;
    }
  }
  return servers.length ? servers[0].id : null;
}

async function loadServers(preferred) {
  const status = await plugin.call('vault.status', {});
  const unlocked = !!(status && status.ok && status.state && status.state.unlocked);
  if (!unlocked) {
    return {
      unlocked: false,
      servers: [],
      selectedId: null,
      message: '个人数据（保险箱）尚未解锁，请先在侧栏解锁后回来刷新。'
    };
  }
  const listed = await plugin.call('vault.entries.list', {});
  if (!listed.ok) {
    return {
      unlocked: false,
      servers: [],
      selectedId: null,
      message: listed.message || '读取服务器配置失败'
    };
  }
  const entries = listed.state && Array.isArray(listed.state.entries)
    ? listed.state.entries
    : [];
  const servers = entries.map(normalizeServer);
  return {
    unlocked: true,
    servers: servers,
    selectedId: pickId(servers, preferred),
    message: ''
  };
}

async function loadServerState(entryId) {
  const envRes = await plugin.call('server_manager.env', { entryId: entryId });
  const appsRes = await plugin.call('server_manager.apps.list', { entryId: entryId });
  const apps = appsRes.ok ? normalizeApps(appsRes.state && appsRes.state.apps) : [];
  const envItems = envRes.ok ? normalizeEnvItems(envRes.state && envRes.state.env) : [];
  let message = '';
  if (!envRes.ok) {
    message = envRes.message || '读取远端环境失败';
  } else if (!appsRes.ok) {
    message = appsRes.message || '读取应用列表失败';
  }
  return { apps: apps, envItems: envItems, message: message };
}

globalThis.pluginUi = {
  title: '服务',

  async onLoad() {
    const info = await loadServers(null);
    return {
      state: {
        unlocked: info.unlocked,
        servers: info.servers,
        selectedId: info.selectedId,
        apps: [],
        envItems: [],
        logsText: '',
        logsTitle: '',
        statusMessage: info.message,
        pickedPath: ''
      },
      form: {
        serverOpen: false,
        editingId: null,
        title: '',
        host: '',
        port: '22',
        user: '',
        identityFile: '',
        privateKey: '',
        remoteBinary: '/usr/local/bin/server-manager',
        knownHostsFile: '',
        deployOpen: false,
        deployId: '',
        deployVersion: '',
        logsOpen: false
      }
    };
  },

  render(ctx) {
    const state = ctx.state || {};
    const form = ctx.form || {};
    const unlocked = state.unlocked === true;
    const servers = Array.isArray(state.servers) ? state.servers : [];
    const apps = Array.isArray(state.apps) ? state.apps : [];
    const envItems = Array.isArray(state.envItems) ? state.envItems : [];
    const selectedId = state.selectedId;
    let selected = null;
    for (let i = 0; i < servers.length; i++) {
      if (servers[i].id === selectedId) {
        selected = servers[i];
        break;
      }
    }

    const children = [];
    children.push(ui.text({
      text: '通过 SSH 管理远端 server-manager 托管的 Go + SQLite 应用；服务器连接与私钥保存在个人数据（保险箱）里。',
      tone: 'secondary',
      size: 'small'
    }));

    if (!unlocked) {
      children.push(ui.section({ title: '需要解锁个人数据' }, [
        ui.text({
          text: state.statusMessage || '保险箱尚未解锁，请先在侧栏解锁后回来刷新。',
          tone: 'secondary'
        }),
        ui.row({ gap: 'sm' }, [
          ui.button({
            label: '重新检查',
            variant: 'primary',
            onTap: ui.action('refresh', {})
          })
        ])
      ]));
      return ui.column({ gap: 'lg' }, children);
    }

    children.push(ui.row({ gap: 'sm', align: 'center' }, [
      ui.button({
        label: '添加服务器',
        variant: 'primary',
        onTap: ui.action('ui.set_form', {
          serverOpen: true,
          editingId: null,
          title: '',
          host: '',
          port: '22',
          user: '',
          identityFile: '',
          privateKey: '',
          remoteBinary: '/usr/local/bin/server-manager',
          knownHostsFile: '',
          pickedPath: ''
        })
      }),
      ui.button({
        label: '刷新',
        variant: 'secondary',
        onTap: ui.action('refresh', {})
      })
    ]));

    children.push(ui.section({
      title: '服务器',
      description: '连接配置来自保险箱中归属本插件的条目，可同时在「保险箱」页面查看。'
    }, [
      ui.dataGrid({
        rows: { bind: 'state.servers' },
        emptyText: '还没有服务器，点击「添加服务器」开始。',
        columns: [
          { key: 'name', label: '名称' },
          { key: 'endpoint', label: 'SSH' },
          { key: 'remoteBinary', label: '远端 CLI' }
        ],
        rowActions: [
          {
            label: '连接',
            variant: 'primary',
            onTap: ui.action('select_server', { entryId: '{{item.id}}' })
          },
          {
            label: '测试',
            variant: 'text',
            onTap: ui.action('ping_server', { entryId: '{{item.id}}' })
          },
          {
            label: '编辑',
            variant: 'text',
            onTap: ui.action('edit_server', { entryId: '{{item.id}}' })
          },
          {
            label: '删除',
            variant: 'danger',
            confirm: {
              title: '删除服务器',
              message: '会从个人数据里删除这条服务器配置及其私钥，确定继续吗？',
              actionLabel: '删除'
            },
            onTap: ui.action('delete_server', { entryId: '{{item.id}}' })
          }
        ]
      })
    ]));

    if (state.statusMessage) {
      children.push(ui.status({
        text: state.statusMessage,
        tone: 'warning'
      }));
    }

    if (selected) {
      children.push(ui.section({
        title: '当前服务器：' + selected.name,
        description: '通过 SSH 调用远端 server-manager CLI；私钥在执行时临时落盘，用完即删。'
      }, [
        ui.keyValue({
          items: [
            { label: 'SSH', value: selected.endpoint },
            { label: '远端 CLI', value: selected.remoteBinary },
            {
              label: '私钥',
              value: selected.hasPrivateKey
                ? '保险箱内保存 PEM（执行时临时落盘）'
                : (selected.identityFile || '走 ssh-agent')
            }
          ]
        }),
        ui.row({ gap: 'sm', align: 'center' }, [
          ui.button({
            label: '刷新应用与环境',
            variant: 'secondary',
            onTap: ui.action('refresh_apps', { entryId: selected.id })
          }),
          ui.button({
            label: '部署 / 升级',
            variant: 'primary',
            onTap: ui.action('ui.set_form', {
              deployOpen: true,
              deployId: '',
              deployVersion: ''
            })
          })
        ])
      ]));

      children.push(ui.section({
        title: '环境',
        description: '来自远端 `server-manager env --json`。'
      }, [
        envItems.length
          ? ui.keyValue({ items: envItems })
          : ui.text({ text: '还没有读取到环境信息，点「刷新应用与环境」。', tone: 'secondary', size: 'small' })
      ]));

      children.push(ui.section({
        title: '受管应用',
        description: '部署、启停、回滚、日志与健康检查都在这里操作。'
      }, [
        ui.dataGrid({
          rows: { bind: 'state.apps' },
          emptyText: '还没有读取到应用列表，点「刷新应用与环境」。',
          columns: [
            { key: 'id', label: 'ID' },
            { key: 'name', label: '名称' },
            { key: 'currentVersion', label: '当前版本' },
            { key: 'unit', label: 'Unit' }
          ],
          rowActions: [
            {
              label: '启动',
              variant: 'text',
              onTap: ui.action('lifecycle', {
                entryId: selected.id,
                id: '{{item.id}}',
                action: 'start'
              })
            },
            {
              label: '停止',
              variant: 'text',
              onTap: ui.action('lifecycle', {
                entryId: selected.id,
                id: '{{item.id}}',
                action: 'stop'
              })
            },
            {
              label: '重启',
              variant: 'text',
              onTap: ui.action('lifecycle', {
                entryId: selected.id,
                id: '{{item.id}}',
                action: 'restart'
              })
            },
            {
              label: '回滚',
              variant: 'text',
              onTap: ui.action('lifecycle', {
                entryId: selected.id,
                id: '{{item.id}}',
                action: 'rollback'
              })
            },
            {
              label: '日志',
              variant: 'text',
              onTap: ui.action('show_logs', {
                entryId: selected.id,
                id: '{{item.id}}'
              })
            },
            {
              label: '健康',
              variant: 'text',
              onTap: ui.action('health_app', {
                entryId: selected.id,
                id: '{{item.id}}'
              })
            }
          ]
        })
      ]));
    }

    children.push(ui.dialog({
      bind: 'form.serverOpen',
      title: '服务器 SSH 配置',
      description: '保存后写入个人数据（保险箱），归属本插件；私钥以 PEM 内容加密存储。',
      closeLabel: '取消'
    }, [
      ui.textField({
        bind: 'form.title',
        label: '名称',
        placeholder: 'user@host（可留空）'
      }),
      ui.textField({
        bind: 'form.host',
        label: 'SSH 主机',
        placeholder: 'server.example.com',
        required: true
      }),
      ui.numberField({
        bind: 'form.port',
        label: 'SSH 端口',
        min: 1,
        max: 65535,
        step: 1
      }),
      ui.textField({
        bind: 'form.user',
        label: 'SSH 用户',
        placeholder: 'deploy',
        required: true
      }),
      ui.row({ gap: 'sm', align: 'center' }, [
        ui.button({
          label: '选择私钥文件…',
          variant: 'secondary',
          onTap: ui.action('ui.pick_file', {
            title: '选择 SSH 私钥文件',
            multiple: false
          })
        }),
        ui.button({
          label: '导入所选文件',
          variant: 'secondary',
          disabledIf: { path: 'state.pickedPath', empty: true },
          onTap: ui.action('import_key', { path: '{{state.pickedPath}}' })
        })
      ]),
      ui.textField({
        bind: 'form.privateKey',
        label: '私钥内容（PEM；留空则沿用已有私钥或走 ssh-agent）',
        multiline: true,
        secret: true
      }),
      ui.textField({
        bind: 'form.remoteBinary',
        label: '远端 CLI',
        placeholder: '/usr/local/bin/server-manager'
      }),
      ui.textField({
        bind: 'form.knownHostsFile',
        label: 'known_hosts（可选）',
        placeholder: 'C:\\Users\\me\\.ssh\\known_hosts'
      }),
      ui.row({ gap: 'sm', justify: 'end' }, [
        ui.button({
          label: '取消',
          variant: 'text',
          onTap: ui.action('ui.set_form', { serverOpen: false })
        }),
        ui.button({
          label: '保存',
          variant: 'primary',
          onTap: ui.action('save_server', {
            entryId: '{{form.editingId}}',
            title: '{{form.title}}',
            host: '{{form.host}}',
            port: '{{form.port}}',
            user: '{{form.user}}',
            identityFile: '{{form.identityFile}}',
            privateKey: '{{form.privateKey}}',
            remoteBinary: '{{form.remoteBinary}}',
            knownHostsFile: '{{form.knownHostsFile}}'
          })
        })
      ])
    ]));

    children.push(ui.dialog({
      bind: 'form.deployOpen',
      title: '部署 / 升级',
      description: '按应用 id 部署指定版本；版本留空则部署 manifest 里的版本。',
      closeLabel: '取消'
    }, [
      ui.textField({
        bind: 'form.deployId',
        label: '应用 ID',
        placeholder: 'billing',
        required: true
      }),
      ui.textField({
        bind: 'form.deployVersion',
        label: '版本号（可选）',
        placeholder: '1.2.0'
      }),
      ui.row({ gap: 'sm', justify: 'end' }, [
        ui.button({
          label: '取消',
          variant: 'text',
          onTap: ui.action('ui.set_form', { deployOpen: false })
        }),
        ui.button({
          label: '部署',
          variant: 'primary',
          disabledIf: { path: 'form.deployId', empty: true },
          onTap: ui.action('deploy_app', {
            entryId: selected ? selected.id : null,
            id: '{{form.deployId}}',
            version: '{{form.deployVersion}}'
          })
        })
      ])
    ]));

    children.push(ui.dialog({
      bind: 'form.logsOpen',
      title: '应用日志',
      closeLabel: '关闭'
    }, [
      ui.text({
        text: { bind: 'state.logsText' },
        fontFamily: 'monospace',
        fontSize: 12
      }),
      ui.row({ gap: 'sm', justify: 'end' }, [
        ui.button({
          label: '关闭',
          variant: 'text',
          onTap: ui.action('ui.set_form', { logsOpen: false })
        })
      ])
    ]));

    return ui.column({ gap: 'lg' }, children);
  }
};

globalThis.pluginActions = {
  async refresh() {
    const info = await loadServers(null);
    return {
      state: {
        unlocked: info.unlocked,
        servers: info.servers,
        selectedId: info.selectedId,
        statusMessage: info.message
      },
      toast: info.unlocked ? '已刷新' : null
    };
  },

  async select_server(params) {
    const entryId = params.entryId;
    const loaded = await loadServerState(entryId);
    const info = await loadServers(entryId);
    return {
      state: {
        unlocked: info.unlocked,
        servers: info.servers,
        selectedId: info.selectedId,
        apps: loaded.apps,
        envItems: loaded.envItems,
        statusMessage: loaded.message || '已连接并读取远端信息'
      }
    };
  },

  async edit_server(params) {
    const got = await plugin.call('vault.entry.get', {
      id: params.entryId,
      includeSecrets: false
    });
    if (!got.ok) {
      return { ok: false, code: got.code, message: got.message };
    }
    const entry = (got.state && got.state.entry) || {};
    const opts = optMap(entry);
    return {
      form: {
        serverOpen: true,
        editingId: entry.id,
        title: entry.title || '',
        host: opts.host || entry.website || '',
        port: opts.port || '22',
        user: opts.user || entry.username || '',
        identityFile: opts.identityFile || '',
        privateKey: '',
        remoteBinary: opts.remoteBinary || '/usr/local/bin/server-manager',
        knownHostsFile: opts.knownHostsFile || '',
        pickedPath: ''
      }
    };
  },

  async import_key(params) {
    const res = await plugin.call('server_manager.identity.import', {
      path: params.path || ''
    });
    if (!res.ok) {
      return { ok: false, code: res.code, message: res.message };
    }
    return {
      form: { privateKey: res.state.privateKey || '' },
      toast: res.toast || '已读取私钥文件'
    };
  },

  async save_server(params) {
    const host = String(params.host || '').trim();
    const user = String(params.user || '').trim();
    const portText = String(params.port || '22').trim();
    const port = parseInt(portText, 10);
    const remoteBinary = String(params.remoteBinary || '').trim() ||
      '/usr/local/bin/server-manager';
    const knownHostsFile = String(params.knownHostsFile || '').trim();
    const identityFile = String(params.identityFile || '').trim();
    if (!host || /\s/.test(host)) {
      return { ok: false, code: 'bad_params', message: '主机不能为空且不能包含空白' };
    }
    if (!user || /\s/.test(user)) {
      return { ok: false, code: 'bad_params', message: '用户不能为空且不能包含空白' };
    }
    if (isNaN(port) || port < 1 || port > 65535) {
      return { ok: false, code: 'bad_params', message: '端口必须在 1-65535 之间' };
    }
    if (remoteBinary.charAt(0) !== '/' || /\s/.test(remoteBinary)) {
      return { ok: false, code: 'bad_params', message: '远端 CLI 必须是绝对路径且不能包含空白' };
    }
    let privateKey = String(params.privateKey || '').trim();
    if (!privateKey && params.entryId !== null && params.entryId !== undefined && params.entryId !== '') {
      const existing = await plugin.call('vault.entry.get', {
        id: params.entryId,
        includeSecrets: true
      });
      if (existing.ok && existing.state && existing.state.entry) {
        const existingOpts = optMap(existing.state.entry);
        privateKey = String(existingOpts.privateKey || '').trim();
      }
    }
    const options = [
      { key: 'host', value: host },
      { key: 'port', value: String(port) },
      { key: 'user', value: user },
      { key: 'remoteBinary', value: remoteBinary }
    ];
    if (knownHostsFile) {
      options.push({ key: 'knownHostsFile', value: knownHostsFile });
    }
    if (identityFile) {
      options.push({ key: 'identityFile', value: identityFile });
    }
    if (privateKey) {
      options.push({ key: 'privateKey', value: privateKey, secret: true });
    }
    const title = String(params.title || '').trim() || (user + '@' + host);
    const saveParams = {
      title: title,
      username: user,
      website: host,
      group: '服务器',
      options: options
    };
    if (params.entryId !== null && params.entryId !== undefined && params.entryId !== '') {
      saveParams.id = params.entryId;
    }
    const saved = await plugin.call('vault.entry.save', saveParams);
    if (!saved.ok) {
      return { ok: false, code: saved.code, message: saved.message };
    }
    const info = await loadServers(params.entryId);
    return {
      state: {
        unlocked: info.unlocked,
        servers: info.servers,
        selectedId: info.selectedId,
        statusMessage: info.message
      },
      form: {
        serverOpen: false,
        editingId: null,
        title: '',
        host: '',
        port: '22',
        user: '',
        identityFile: '',
        privateKey: '',
        remoteBinary: '/usr/local/bin/server-manager',
        knownHostsFile: '',
        pickedPath: ''
      },
      toast: saved.toast || '服务器配置已保存到个人数据'
    };
  },

  async delete_server(params) {
    const deleted = await plugin.call('vault.entry.delete', {
      id: params.entryId
    });
    if (!deleted.ok) {
      return { ok: false, code: deleted.code, message: deleted.message };
    }
    const info = await loadServers(null);
    return {
      state: {
        unlocked: info.unlocked,
        servers: info.servers,
        selectedId: info.selectedId,
        apps: [],
        envItems: [],
        statusMessage: info.message
      },
      toast: deleted.toast || '已删除'
    };
  },

  async ping_server(params) {
    const res = await plugin.call('server_manager.ping', {
      entryId: params.entryId
    });
    if (!res.ok) {
      return {
        state: { statusMessage: res.message || '连接失败' },
        ok: false,
        code: res.code,
        message: res.message
      };
    }
    return {
      state: { statusMessage: res.toast || 'SSH 连接正常' }
    };
  },

  async refresh_apps(params) {
    const loaded = await loadServerState(params.entryId);
    return {
      state: {
        apps: loaded.apps,
        envItems: loaded.envItems,
        statusMessage: loaded.message || ''
      },
      toast: loaded.message ? null : '已刷新远端信息'
    };
  },

  async deploy_app(params) {
    const res = await plugin.call('server_manager.apps.deploy', {
      entryId: params.entryId,
      id: String(params.id || '').trim(),
      version: String(params.version || '').trim()
    });
    if (!res.ok) {
      return { ok: false, code: res.code, message: res.message };
    }
    const loaded = await loadServerState(params.entryId);
    return {
      state: {
        apps: loaded.apps,
        envItems: loaded.envItems,
        statusMessage: res.toast || '部署完成'
      },
      form: { deployOpen: false },
      toast: res.toast || '部署完成'
    };
  },

  async lifecycle(params) {
    const action = String(params.action || '');
    const allowed = ['start', 'stop', 'restart', 'rollback'];
    if (allowed.indexOf(action) < 0) {
      return { ok: false, code: 'bad_params', message: '未知的启停动作' };
    }
    const res = await plugin.call('server_manager.apps.' + action, {
      entryId: params.entryId,
      id: String(params.id || '').trim()
    });
    if (!res.ok) {
      return { ok: false, code: res.code, message: res.message };
    }
    const loaded = await loadServerState(params.entryId);
    return {
      state: {
        apps: loaded.apps,
        envItems: loaded.envItems,
        statusMessage: res.toast || '完成'
      },
      toast: res.toast || '完成'
    };
  },

  async show_logs(params) {
    const res = await plugin.call('server_manager.apps.logs', {
      entryId: params.entryId,
      id: String(params.id || '').trim(),
      lines: 200
    });
    const text = res.ok
      ? extractLogs(res.state && res.state.logs)
      : (res.message || '读取日志失败');
    return {
      state: {
        logsTitle: String(params.id || '') + ' 日志',
        logsText: truncate(text || '（无输出）', 3800)
      },
      form: { logsOpen: true }
    };
  },

  async health_app(params) {
    const res = await plugin.call('server_manager.apps.health', {
      entryId: params.entryId,
      id: String(params.id || '').trim()
    });
    if (!res.ok) {
      return {
        state: { statusMessage: res.message || '健康检查失败' },
        ok: false,
        code: res.code,
        message: res.message
      };
    }
    return {
      state: { statusMessage: res.toast || '健康检查通过' }
    };
  }
};
