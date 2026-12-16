// Data entry layout for the manual workbench. No prompts or automation.
export const forms = {
  req: {
    name: '需求说明书',
    short: '需求',
    action: '新建需求',
    edit: '修改需求',
    submit: '提交需求',
  },
  design: {
    name: '设计方案',
    short: '方案',
    action: '创建方案',
    edit: '编辑方案',
    submit: '提交方案',
    parent: 'req',
  },
  dev: {
    name: '开发记录',
    short: '开发',
    action: '登记开发',
    submit: '提交开发记录',
    parent: 'design',
    fields: [
      ['sha', 'Git 提交', 'git'],
      ['changes', '变更说明', 'required'],
      ['self', '自测情况'],
      ['notes', '测试注意事项'],
    ],
  },
  test: {
    name: '测试报告',
    short: '测试',
    action: '登记测试',
    submit: '提交测试报告',
    parent: 'dev',
  },
}
