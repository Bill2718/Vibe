# Vibe 桌面界面评审

本轮以通用研发管理平台为定位。登录、导航和浏览器页签统一使用 Vibe。白色工作区承载正文，浅绿色渐变与波纹只用于登录背景和系统概览。绿色突出当前选择和主要操作，琥珀色标出旧版本依据，文字保留明确结论。

| 场景 | 调整与验收重点 | 原界面 | 当前界面 |
|---|---|---|---|
| 登录与导航 | 五个工作区横向排列。账号管理、修改密码和退出收在右上角个人菜单 | [登录](before/login.png) | [登录](../acceptance/screens/login.png) · [个人菜单](../acceptance/screens/user-menu.png) |
| 需求管理 | 编号、版本、提交次数和测试依据各占独立列。长列表固定表头，打开详情后可回到原位置 | [看板](before/board.png) | [看板](../acceptance/screens/board.png) · [长列表](../acceptance/screens/dense.png) |
| 正文与历史 | 展开全文阅读，右侧可切换历史版本。对比时按章节左右对齐，支持只看变化 | [原对比](before/compare.png) | [详情](../acceptance/screens/detail.png) · [对比](../acceptance/screens/compare.png) |
| 填写与预览 | 需求、方案、测试共用 BlockNote。选中文字显示格式工具栏，空行按 / 插入内容。拖动手柄调整章节，表格支持行列编辑。上游依据可以收起 | [预览](before/preview.png) · [设计](before/design.png) | [预览](../acceptance/screens/preview.png) · [设计](../acceptance/screens/design.png) |
| 开发与测试 | 开发登记显示选定提交，测试报告保留历史结论并可回查真实依据 | [测试报告](before/report.png) | [开发登记](../acceptance/screens/dev-form.png) · [测试报告](../acceptance/screens/report.png) |
| 系统与成员 | 档案汇总仓库和成员信息，按系统勾选多角色，停用系统与移除成员需确认 | [成员](before/members.png) | [系统档案](../acceptance/screens/system.png) · [角色](../acceptance/screens/roles.png) |

截图来自本地浏览器，示例记录与隔离验收记录分别生成，版本号和时间可能不同。详见[验收记录](../acceptance/README.md)。
