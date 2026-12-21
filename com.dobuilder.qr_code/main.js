// 二维码生成插件的包内逻辑（QuickJS）。
//
// 这里的脚本只做动作编排与参数整理；二维码编码、弹保存对话框、写文件都是
// 宿主动作 qr.generate / qr.save。脚本通过 plugin.call 调用 manifest.uses
// 里声明的宿主动作，返回值必须是 {state, form, toast, close, ok, code, message}
// 里的字段组成的普通对象。
globalThis.pluginActions = {
  async generate(params) {
    const text = typeof params.text === 'string' ? params.text.trim() : '';
    if (!text) {
      return { ok: false, code: 'empty_text', message: '请输入要生成二维码的文本' };
    }
    const result = await plugin.call('qr.generate', { text: text });
    if (!result.ok) {
      return { ok: false, code: result.code, message: result.message };
    }
    return { state: result.state };
  },

  async save(params) {
    const text = typeof params.text === 'string' ? params.text.trim() : '';
    const result = await plugin.call('qr.save', { text: text });
    return {
      ok: result.ok,
      toast: result.toast,
      code: result.code,
      message: result.message
    };
  }
};
