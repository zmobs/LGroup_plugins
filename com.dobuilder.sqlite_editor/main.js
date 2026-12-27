// SQLite 编辑工具的脚本 UI 试点。
//
// UI 由 QuickJS 在运行时返回组件树；组件仍走宿主白名单，动作仍走 sqlite.* /
// ui.* 宿主动作。这里只做视图编排，不直接读写文件或数据库。
globalThis.pluginUi = {
  title: 'SQLite 编辑工具',

  onLoad(ctx) {
    const form = ctx.form || {};
    return { form: { sql: typeof form.sql === 'string' ? form.sql : '' } };
  },

  render(ctx) {
    const state = ctx.state || {};
    const form = ctx.form || {};
    const env = ctx.env || {};
    const compact = env.viewportClass === 'xs';
    const open = state.open === true;

    const addDialog = ui.dialog(
      {
        bind: 'form.addOpen',
        title: '新增行',
        description: '字段来自当前表的 PRAGMA table_info；留空写入 NULL。',
        closeLabel: '取消',
      },
      [
        ui.dynamicForm({
          bind: 'form.row',
          fields: { bind: 'state.columns' },
          emptyText: '请先选择一张表。',
        }),
        ui.row({ gap: 'sm', justify: 'end' }, [
          ui.button({
            label: '取消',
            variant: 'text',
            onTap: ui.action('ui.set_form', { addOpen: false }),
          }),
          ui.button({
            label: '保存',
            variant: 'primary',
            onTap: ui.action('sqlite.row.insert', {
              id: state.sessionId,
              table: state.table,
              values: '{{form.row}}',
              page: state.page || 0,
            }),
          }),
        ]),
      ],
    );

    const editDialog = ui.dialog(
      {
        bind: 'form.editOpen',
        title: '编辑行',
        description: '保存后按 rowid 更新这一行。',
        closeLabel: '取消',
      },
      [
        ui.dynamicForm({
          bind: 'form.row',
          fields: { bind: 'state.columns' },
          emptyText: '请先选择一张表。',
        }),
        ui.row({ gap: 'sm', justify: 'end' }, [
          ui.button({
            label: '取消',
            variant: 'text',
            onTap: ui.action('ui.set_form', { editOpen: false }),
          }),
          ui.button({
            label: '保存修改',
            variant: 'primary',
            onTap: ui.action('sqlite.row.update', {
              id: state.sessionId,
              table: state.table,
              rowid: '{{form.editRowid}}',
              values: '{{form.row}}',
              page: state.page || 0,
            }),
          }),
        ]),
      ],
    );

    const databaseActions = [
      ui.button({
        label: '选择数据库',
        variant: 'secondary',
        onTap: ui.action('ui.pick_file', {
          title: '选择 SQLite 数据库',
          extensions: ['db', 'sqlite', 'sqlite3'],
          multiple: false,
        }),
      }),
      ui.button({
        label: '打开',
        variant: 'primary',
        disabledIf: { path: 'state.pickedPath', empty: true },
        onTap: ui.action('sqlite.open', { path: state.pickedPath }),
      }),
      ui.button({
        label: '关闭数据库',
        variant: 'text',
        visibleIf: { path: 'state.open', equals: true },
        confirm: {
          title: '关闭数据库',
          message: '关闭后当前表数据和未保存的编辑会丢失。',
          actionLabel: '关闭',
        },
        onTap: ui.action('sqlite.close', { id: state.sessionId }),
      }),
    ];

    return ui.column({ gap: 'lg' }, [
      ui.text({
        text: '选择 SQLite 数据库后可以浏览表、分页查看数据、按行增删改，也可以执行 SQL。数据库连接由宿主持有，插件只拿到会话 id。',
        tone: 'secondary',
        size: 'small',
      }),
      compact
        ? ui.column({ gap: 'sm' }, databaseActions)
        : ui.row({ gap: 'sm', align: 'center', wrap: true }, databaseActions),
      ui.keyValue({
        visibleIf: { path: 'state.open', equals: true },
        items: [
          { label: '数据库', value: { bind: 'state.dbPath' } },
          { label: '表数量', value: { bind: 'state.tableCount' } },
        ],
      }),
      ...(open
        ? [
            ui.section(
              {
                title: '表',
                description: '按行数从 sqlite_master 读取；点「查看」进入分页数据。',
              },
              [
                ui.row({ gap: 'sm' }, [
                  ui.button({
                    label: '刷新表清单',
                    variant: 'secondary',
                    onTap: ui.action('sqlite.tables', { id: state.sessionId }),
                  }),
                ]),
                ui.dataGrid({
                  rows: { bind: 'state.tables' },
                  emptyText: '这个数据库里没有可浏览的表。',
                  columns: [
                    { key: 'name', label: '表名' },
                    { key: 'countLabel', label: '行数' },
                  ],
                  rowActions: [
                    {
                      label: '查看',
                      variant: 'text',
                      onTap: ui.action('sqlite.table', {
                        id: state.sessionId,
                        table: '{{item.name}}',
                        page: 0,
                      }),
                    },
                  ],
                }),
              ],
            ),
            ui.section(
              {
                title: '数据',
                description: '每页 50 行；编辑与删除需要表有 rowid。',
              },
              [
                ui.keyValue({
                  items: [
                    { label: '当前表', value: { bind: 'state.table' } },
                    { label: '页码', value: { bind: 'state.page' } },
                    { label: '总页数', value: { bind: 'state.pageCount' } },
                    { label: '总行数', value: { bind: 'state.total' } },
                  ],
                }),
                ui.row({ gap: 'sm', align: 'center' }, [
                  ui.button({
                    label: '上一页',
                    variant: 'secondary',
                    disabledIf: { path: 'state.hasPrev', equals: false },
                    onTap: ui.action('sqlite.page', {
                      id: state.sessionId,
                      table: state.table,
                      page: state.page,
                      direction: 'prev',
                    }),
                  }),
                  ui.button({
                    label: '下一页',
                    variant: 'secondary',
                    disabledIf: { path: 'state.hasNext', equals: false },
                    onTap: ui.action('sqlite.page', {
                      id: state.sessionId,
                      table: state.table,
                      page: state.page,
                      direction: 'next',
                    }),
                  }),
                  ui.button({
                    label: '刷新',
                    variant: 'text',
                    onTap: ui.action('sqlite.table', {
                      id: state.sessionId,
                      table: state.table,
                      page: state.page,
                    }),
                  }),
                  ui.button({
                    label: '新增行',
                    variant: 'primary',
                    disabledIf: { path: 'state.table', empty: true },
                    onTap: ui.action('sqlite.row.blank', {
                      id: state.sessionId,
                      table: state.table,
                    }),
                  }),
                ]),
                ui.dataGrid({
                  rows: { bind: 'state.rows' },
                  columnsBind: { bind: 'state.columns' },
                  emptyText: '选择一张表后显示数据。',
                  rowActions: [
                    {
                      label: '编辑',
                      variant: 'text',
                      disabledIf: { path: 'state.hasRowid', equals: false },
                      onTap: ui.action('sqlite.row.load', {
                        id: state.sessionId,
                        table: state.table,
                        rowid: '{{item._rowid_}}',
                      }),
                    },
                    {
                      label: '删除',
                      variant: 'danger',
                      disabledIf: { path: 'state.hasRowid', equals: false },
                      confirm: {
                        title: '删除这一行',
                        message: '删除后无法恢复，确定继续吗？',
                        actionLabel: '删除',
                      },
                      onTap: ui.action('sqlite.row.delete', {
                        id: state.sessionId,
                        table: state.table,
                        rowid: '{{item._rowid_}}',
                        page: state.page,
                      }),
                    },
                  ],
                }),
              ],
            ),
            ui.section(
              {
                title: 'SQL',
                description: '查询语句返回结果集；写语句返回影响行数。执行前请确认目标数据库。',
              },
              [
                ui.codeEditor({
                  bind: 'form.sql',
                  label: 'SQL',
                  placeholder: 'SELECT * FROM sqlite_master LIMIT 20',
                  minLines: 6,
                  maxLines: 14,
                }),
                ui.row({ gap: 'sm', align: 'center' }, [
                  ui.button({
                    label: '执行 SQL',
                    variant: 'primary',
                    confirm: {
                      title: '执行 SQL',
                      message: 'SQL 会直接作用于当前数据库；写语句可能修改或删除数据。',
                      actionLabel: '执行',
                    },
                    onTap: ui.action('sqlite.exec', {
                      id: state.sessionId,
                      sql: '{{form.sql}}',
                    }),
                  }),
                  ui.status({
                    text: { bind: 'state.sqlResultLabel' },
                    tone: 'secondary',
                    icon: 'info',
                    visibleIf: { path: 'state.sqlResultLabel', exists: true },
                  }),
                ]),
                ui.dataGrid({
                  rows: { bind: 'state.sqlRows' },
                  columnsBind: { bind: 'state.sqlColumns' },
                  emptyText: '查询没有返回行。',
                  visibleIf: { path: 'state.sqlKind', equals: 'query' },
                }),
              ],
            ),
          ]
        : []),
      addDialog,
      editDialog,
    ]);
  },
};
