# 方案设计助手实测

2026-12-16，桌面 DSH · deepseek-v4-flash，Chrome，隔离 PostgreSQL。运行 [npm run test:design 对应测试](../../../tests/design-browser.mjs)，使用合成工单仓库 main 分支提交 `ff390144b55ec433c6547fa22b4b374686232c74`。仅将合成样例作为项目材料发送给模型。临时库和 Git 副本在结束后已清理。

| 操作 | 结果 |
|---|---|
| 选择需求 V2，读取富文本验收表，调查 Git | [助手](design-assistant.png) 返回真实模型标识、对应 SHA 和 src/work-orders.js 位置 |
| 复核后全部采用 | [1440 宽编辑区](design-editor.png) 五章顺序正确，保留可编辑正文 |
| 检查长文、换行与编号 | [1024 宽编辑区](design-narrow.png) 无横向溢出。实施任务和测试建议均有 AC-01、AC-02 |
| [预览](design-preview.png) 后提交方案 V1 | 对应需求 V2。管理员回读五章证据，SHA 一致 |
| 刷新查看[详情](design-record.png)，再[编辑](design-reopened.png) | 五章及刷新规则可读。检查遗漏后正文未变 |
| 只修订技术设计并提交方案 V2 | 原方案 V1 完整保留。V2 其余四章与 V1 数据一致 |
| 错误需求号、过期方案版本、未开启设计 Git 授权、缺少设计角色 | 接口分别返回 400、409、409、403 |

以上验证覆盖模型生成和文档操作，未运行工单业务代码。模型措辞可能随每次请求变化。生产实例、真实业务仓库和完整异常矩阵未测试。
