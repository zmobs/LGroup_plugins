// 音乐键盘：脚本 UI 只做布局、曲目与编排；全局键盘钩子、音频与任务记录都在宿主。
//
// `plugin.call` 只能调用 manifest.uses 里声明的宿主动作；
// keyGrid 的 `active.session` 指向 `input.keyboard.start` 返回的会话 id，
// 按键高亮由宿主状态通道直接推送，不经过本脚本。

const MELODY_KEYS = [
  { label: '1', vk: 0x31, scan: 0x02 },
  { label: '2', vk: 0x32, scan: 0x03 },
  { label: '3', vk: 0x33, scan: 0x04 },
  { label: '4', vk: 0x34, scan: 0x05 },
  { label: '5', vk: 0x35, scan: 0x06 },
  { label: '6', vk: 0x36, scan: 0x07 },
  { label: '7', vk: 0x37, scan: 0x08 },
  { label: '8', vk: 0x38, scan: 0x09 },
  { label: '9', vk: 0x39, scan: 0x0a },
  { label: '0', vk: 0x30, scan: 0x0b },
  { label: '-', vk: 0xbd, scan: 0x0c },
  { label: '=', vk: 0xbb, scan: 0x0d }
];

const KEY_ROWS = [
  [
    ['Esc', 0x1b, 1], ['F1', 0x70, 1], ['F2', 0x71, 1], ['F3', 0x72, 1],
    ['F4', 0x73, 1], ['F5', 0x74, 1], ['F6', 0x75, 1], ['F7', 0x76, 1],
    ['F8', 0x77, 1], ['F9', 0x78, 1], ['F10', 0x79, 1], ['F11', 0x7a, 1],
    ['F12', 0x7b, 1]
  ],
  [
    ['`', 0xc0, 1], ['1', 0x31, 1], ['2', 0x32, 1], ['3', 0x33, 1],
    ['4', 0x34, 1], ['5', 0x35, 1], ['6', 0x36, 1], ['7', 0x37, 1],
    ['8', 0x38, 1], ['9', 0x39, 1], ['0', 0x30, 1], ['-', 0xbd, 1],
    ['=', 0xbb, 1], ['Backspace', 0x08, 2]
  ],
  [
    ['Tab', 0x09, 1.5], ['Q', 0x51, 1], ['W', 0x57, 1], ['E', 0x45, 1],
    ['R', 0x52, 1], ['T', 0x54, 1], ['Y', 0x59, 1], ['U', 0x55, 1],
    ['I', 0x49, 1], ['O', 0x4f, 1], ['P', 0x50, 1], ['[', 0xdb, 1],
    [']', 0xdd, 1], ['\\', 0xdc, 1.5]
  ],
  [
    ['Caps', 0x14, 1.7], ['A', 0x41, 1], ['S', 0x53, 1], ['D', 0x44, 1],
    ['F', 0x46, 1], ['G', 0x47, 1], ['H', 0x48, 1], ['J', 0x4a, 1],
    ['K', 0x4b, 1], ['L', 0x4c, 1], [';', 0xba, 1], ["'", 0xde, 1],
    ['Enter', 0x0d, 2.4]
  ],
  [
    ['Shift', 0xa0, 2.3], ['Z', 0x5a, 1], ['X', 0x58, 1], ['C', 0x43, 1],
    ['V', 0x56, 1], ['B', 0x42, 1], ['N', 0x4e, 1], ['M', 0x4d, 1],
    [',', 0xbc, 1], ['.', 0xbe, 1], ['/', 0xbf, 1], ['Shift', 0xa1, 2.7]
  ],
  [
    ['Ctrl', 0xa2, 1.3], ['Win', 0x5b, 1.3], ['Alt', 0xa4, 1.3],
    ['Space', 0x20, 6], ['Alt', 0xa5, 1.3], ['Win', 0x5c, 1.3],
    ['Menu', 0x5d, 1.3], ['Ctrl', 0xa3, 1.3]
  ]
];

function buildKeys() {
  const result = [];
  let y = 0;
  let columns = 0;
  for (let r = 0; r < KEY_ROWS.length; r += 1) {
    let x = 0;
    for (let i = 0; i < KEY_ROWS[r].length; i += 1) {
      const item = KEY_ROWS[r][i];
      result.push({
        id: String(item[1]),
        label: item[0],
        x: x,
        y: y,
        w: item[2],
        h: 1,
        kind: 'white'
      });
      x += item[2];
    }
    if (x > columns) columns = x;
    y += 1;
  }
  return { keys: result, columns: Math.ceil(columns), rows: KEY_ROWS.length };
}

const keyLayout = buildKeys();

function n(degree, beats) {
  return { degree: degree, beats: beats === undefined ? 1 : beats };
}

function rest(beats) {
  return n(-1, beats);
}

const SONGS = [
  {
    id: 'scale',
    title: '五声音阶',
    summary: '从最低音走到最高音再走回来，先熟悉 12 个键的位置。',
    bpm: 100,
    notes: MELODY_KEYS.map(function (_, i) { return n(i, 0.5); })
      .concat([rest(0.5)])
      .concat(MELODY_KEYS.slice(0, -1).reverse().map(function (_, i) {
        return n(MELODY_KEYS.length - 2 - i, 0.5);
      }))
  },
  {
    id: 'morning',
    title: '晨光',
    summary: '分解和弦练习：每一小节都是一个和弦的四个音。',
    bpm: 92,
    notes: [
      n(0), n(2), n(4), n(5), n(4), n(2), n(0), rest(),
      n(3), n(5), n(7), n(8), n(7), n(5), n(3), rest(),
      n(5), n(7), n(9), n(10), n(9), n(7), n(5), rest(),
      n(4), n(6), n(8), n(9), n(6), n(4), n(2), n(0)
    ]
  },
  {
    id: 'rain',
    title: '小雨点',
    summary: '跳音节奏：隔一个键点一下，练轻快短促的触键。',
    bpm: 120,
    notes: [
      n(7, 0.5), rest(0.5), n(5, 0.5), rest(0.5), n(3, 0.5), rest(0.5),
      n(5, 0.5), rest(0.5), n(9, 0.5), rest(0.5), n(7, 0.5), rest(0.5),
      n(5, 0.5), rest(0.5), n(7, 0.5), rest(0.5), n(8, 0.5), rest(0.5),
      n(6, 0.5), rest(0.5), n(4, 0.5), rest(0.5), n(6, 0.5), rest(0.5),
      n(7, 0.5), rest(0.5), n(5, 0.5), rest(0.5), n(3, 0.5), rest(0.5),
      n(1, 0.5), rest(0.5)
    ]
  },
  {
    id: 'breeze',
    title: '山风',
    summary: '两小节一句：先四个音上行，再回到低音收尾。',
    bpm: 84,
    notes: [
      n(3), n(4), n(5), n(6), n(5), n(4), n(3), rest(),
      n(6), n(7), n(8), n(9), n(7), n(6), n(5), rest(),
      n(4), n(5), n(6), n(4), n(3), n(2), n(1), rest(),
      n(1), n(2), n(3), n(4), n(3), rest(3)
    ]
  },
  {
    id: 'echo',
    title: '回声',
    summary: '同一句弹两遍再往下走，模仿山谷里的回声。',
    bpm: 96,
    notes: [
      n(0), n(2), n(4), rest(), n(0), n(2), n(4), rest(),
      n(5), n(4), n(2), n(0), n(2), rest(3),
      n(3), n(5), n(7), rest(), n(3), n(5), n(7), rest(),
      n(8), n(7), n(5), n(3), n(5), rest(3)
    ]
  }
];

function songById(id) {
  for (let i = 0; i < SONGS.length; i += 1) {
    if (SONGS[i].id === id) return SONGS[i];
  }
  return SONGS[0];
}

function songOptions() {
  return SONGS.map(function (song) {
    return { label: song.title, value: song.id };
  });
}

function notesFor(song) {
  const result = [];
  for (let i = 0; i < song.notes.length; i += 1) {
    const note = song.notes[i];
    const beats = note.beats === undefined ? 1 : note.beats;
    if (note.degree < 0) {
      // 宿主序列协议没有 rest 音符：把休止时值加到前一个音上，
      // 让下一个音推迟开始，而不是把停顿整段丢掉。
      if (result.length > 0) {
        result[result.length - 1].beats += beats;
      }
      continue;
    }
    const key = MELODY_KEYS[note.degree];
    result.push({ vk: key.vk, scan: key.scan, beats: beats });
  }
  return result;
}

function text(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

async function capture(running) {
  return running ? '正在捕获键盘' : '键盘已归还系统';
}

globalThis.pluginUi = {
  subscriptions: [
    {
      id: 'native_status',
      source: 'native.com.dobuilder.keyboard_music',
      channel: 'status',
      onEvent: { action: 'handle_native_status' }
    }
  ],

  onLoad(ctx) {
    return {
      state: {
        running: false,
        captureSession: '',
        playing: false,
        runId: '',
        statusText: '未开始',
        statusTone: 'secondary',
        diagnosticsText: '开启捕获后这里显示钩子心跳。'
      },
      form: {
        style: 'marimba',
        volume: 75,
        song: 'scale'
      }
    };
  },

  render(ctx) {
    const state = ctx.state || {};
    const form = ctx.form || {};
    const running = state.running === true;
    const playing = state.playing === true;
    const selectedSong = songById(form.song);

    return ui.column({ gap: 'md', padding: 'md' }, [
      ui.row({ gap: 'sm', align: 'center', justify: 'spaceBetween' }, [
        ui.column({ gap: 'xs' }, [
          ui.text({ text: '音乐键盘', size: 'large', weight: 'bold' }),
          ui.text({
            text: '开启后全局接管键盘；离开页面、最小化到托盘或退出软件会立即停止。',
            tone: 'secondary',
            size: 'small'
          })
        ]),
        ui.status({
          text: state.statusText || (running ? '正在捕获' : '未开始'),
          tone: running ? 'success' : 'secondary',
          icon: running ? 'success' : 'info'
        })
      ]),
      ui.row({ gap: 'sm', align: 'center' }, [
        ui.button({
          label: '开始捕获',
          variant: 'primary',
          disabledIf: { path: 'state.running', equals: true },
          onTap: ui.action('start_capture', {
            style: '{{form.style}}',
            volume: '{{form.volume}}'
          })
        }),
        ui.button({
          label: '停止捕获',
          variant: 'secondary',
          disabledIf: { path: 'state.running', equals: false },
          onTap: ui.action('stop_capture', { id: state.captureSession })
        }),
        ui.button({
          label: '诊断 / 刷新状态',
          variant: 'text',
          onTap: ui.action('diagnostics', { id: state.captureSession })
        })
      ]),
      ui.keyGrid({
        height: 180,
        columns: keyLayout.columns,
        rows: keyLayout.rows,
        keys: keyLayout.keys,
        active: { session: '{{state.captureSession}}', field: 'pressed' }
      }),
      ui.section({ title: '音色与音量', gap: 'sm' }, [
        ui.select({
          bind: 'form.style',
          label: '音色',
          options: [
            { label: '木琴', value: 'marimba' },
            { label: '8-bit', value: 'chip' },
            { label: '打字机', value: 'typewriter' }
          ],
          onChange: ui.action('apply_style', {
            id: '{{state.captureSession}}',
            instrument: '{{form.style}}'
          })
        }),
        ui.select({
          bind: 'form.volume',
          label: '音量',
          options: [
            { label: '25%', value: 25 },
            { label: '50%', value: 50 },
            { label: '75%', value: 75 },
            { label: '100%', value: 100 }
          ],
          onChange: ui.action('apply_volume', {
            id: '{{state.captureSession}}',
            volume: '{{form.volume}}'
          })
        })
      ]),
      ui.section({ title: '曲目播放', gap: 'sm' }, [
        ui.text({ text: selectedSong.summary, tone: 'secondary', size: 'small' }),
        ui.row({ gap: 'sm', align: 'center' }, [
          ui.select({
            bind: 'form.song',
            label: '曲目',
            options: songOptions()
          }),
          ui.button({
            label: '播放',
            variant: 'primary',
            disabledIf: { path: 'state.running', equals: true },
            onTap: ui.action('play_song', {
              song: '{{form.song}}',
              instrument: '{{form.style}}',
              volume: '{{form.volume}}'
            })
          }),
          ui.button({
            label: '停止播放',
            variant: 'text',
            disabledIf: { path: 'state.playing', equals: false },
            onTap: ui.action('stop_song')
          })
        ]),
        ui.text({
          text: playing ? '播放中，任务中心可以看到进度并取消。' : '播放与捕获互斥；开始捕获前请先停止播放。',
          tone: 'secondary',
          size: 'small'
        })
      ]),
      ui.section({ title: '运行状态', gap: 'sm' }, [
        ui.keyValue({
          items: [
            { label: '捕获', value: running ? '运行中' : '未开始' },
            { label: '音色', value: form.style || 'marimba' },
            { label: '音量', value: String(form.volume === undefined ? 75 : form.volume) + '%' }
          ]
        }),
        ui.text({ text: state.diagnosticsText || '', tone: 'secondary', size: 'small' })
      ]),
      ui.section({ title: '安全说明', gap: 'sm' }, [
        ui.text({
          text: '捕获期间按键会被拦截并变成声音。Ctrl+Alt+Q 是紧急退出；以管理员身份运行的程序不受钩子拦截。',
          tone: 'secondary',
          size: 'small'
        })
      ])
    ]);
  }
};

globalThis.pluginActions = {
  async start_capture(params) {
    await plugin.call('audio.sequence.stop', {});
    const started = await plugin.call('native.start', {});
    if (!started.ok) {
      return {
        ok: false,
        code: started.code || 'native_failed',
        message: started.message || '原生进程启动失败'
      };
    }
    const sessionId = started.state.sessionId;
    const style = text(params && params.style, 'marimba');
    const rawVolume = params && params.volume;
    const parsedVolume = typeof rawVolume === 'number'
      ? rawVolume
      : Number(rawVolume);
    const volume = isNaN(parsedVolume) ? 75 : parsedVolume;
    const result = await plugin.call('native.call', {
      id: sessionId,
      command: 'start',
      params: { style: style, volume: volume }
    });
    if (!result.ok) {
      await plugin.call('native.stop', { id: sessionId });
      return {
        ok: false,
        code: result.code || 'capture_failed',
        message: result.message || '键盘捕获启动失败'
      };
    }
    return {
      state: {
        running: true,
        captureSession: sessionId,
        playing: false,
        runId: '',
        statusText: '正在捕获',
        diagnosticsText: '正在读取钩子心跳…'
      },
      toast: '键盘捕获已开启'
    };
  },

  async stop_capture(params) {
    const id = text(params && params.id, '');
    const result = await plugin.call('native.stop', { id: id });
    // 会话已经不在了（not_found）等同于已经归还键盘；其它失败保持 running，
    // 避免界面说「已停止」而钩子还在拦截。
    const stopped = result.ok || result.code === 'not_found';
    if (!stopped) {
      return {
        ok: false,
        code: result.code || 'stop_failed',
        message: result.message || '停止捕获失败'
      };
    }
    return {
      ok: true,
      state: {
        running: false,
        captureSession: '',
        statusText: '未开始',
        diagnosticsText: '键盘已归还系统。'
      },
      toast: result.toast || '键盘已归还系统'
    };
  },

  async handle_native_status(params) {
    const envelope = params && params.event;
    const data = envelope && envelope.data;
    if (!data || data.running !== false) {
      return { ok: true, rerender: false };
    }
    await plugin.call('native.stop', {});
    return {
      state: {
        running: false,
        captureSession: '',
        statusText: '未开始',
        diagnosticsText: '原生进程已停止：' + text(data.reason, '未知原因')
      }
    };
  },

  async diagnostics(params) {
    const id = text(params && params.id, '');
    if (!id) {
      return { state: { diagnosticsText: '请先开始捕获。' } };
    }
    const result = await plugin.call('native.status', { id: id });
    const data = result.state && result.state.diagnostics;
    const stillRunning = result.state && result.state.running === true;
    if (!data) {
      return {
        state: {
          running: false,
          captureSession: '',
          statusText: '未开始',
          diagnosticsText: '没有原生快照，捕获可能已经停止。'
        }
      };
    }
    return {
      state: {
        running: stillRunning,
        captureSession: stillRunning ? id : '',
        statusText: stillRunning ? '正在捕获' : '未开始',
        diagnosticsText:
          '钩子收到按键 ' + data.hookEvents + ' 次；音频：' +
          (data.audioRunning ? '运行中' : '未运行')
      }
    };
  },

  async apply_style(params) {
    if (!text(params && params.id, '')) {
      return { ok: true, rerender: false };
    }
    const instrument = text(params && params.instrument, 'marimba');
    const result = await plugin.call('native.call', {
      id: text(params && params.id, ''),
      command: 'set_style',
      params: { style: instrument }
    });
    return {
      ok: result.ok,
      message: result.message,
      toast: result.ok ? '音色已切换' : result.message
    };
  },

  async apply_volume(params) {
    if (!text(params && params.id, '')) {
      return { ok: true, rerender: false };
    }
    const rawVolume = params && params.volume;
    const parsedVolume = typeof rawVolume === 'number'
      ? rawVolume
      : Number(rawVolume);
    if (isNaN(parsedVolume)) {
      return { ok: false, code: 'bad_params', message: '音量不合法' };
    }
    const result = await plugin.call('native.call', {
      id: text(params && params.id, ''),
      command: 'set_volume',
      params: { volume: parsedVolume }
    });
    return {
      ok: result.ok,
      message: result.message,
      toast: result.ok ? '音量已保存' : result.message
    };
  },

  async play_song(params) {
    const song = songById(text(params && params.song, 'scale'));
    // 先停掉上一段，避免连点叠加多条序列。
    await plugin.call('audio.sequence.stop', {});
    const rawVolume = params && params.volume;
    const parsedVolume = typeof rawVolume === 'number'
      ? rawVolume
      : Number(rawVolume);
    const volume = isNaN(parsedVolume) ? 75 : parsedVolume;
    const result = await plugin.call('audio.sequence.play', {
      label: '音乐键盘 · ' + song.title,
      notes: notesFor(song),
      bpm: song.bpm,
      instrument: text(params && params.instrument, 'marimba'),
      volume: volume
    });
    if (!result.ok) {
      return {
        ok: false,
        code: result.code || 'play_failed',
        message: result.message || '播放失败'
      };
    }
    return {
      state: {
        playing: true,
        runId: result.state.runId,
        diagnosticsText: '正在播放：' + song.title
      },
      toast: '开始播放《' + song.title + '》'
    };
  },

  async stop_song() {
    const result = await plugin.call('audio.sequence.stop', {});
    return {
      ok: result.ok,
      state: { playing: false, runId: '' },
      toast: result.toast || '已停止播放'
    };
  }
};
