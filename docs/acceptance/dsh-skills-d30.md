# D26～D30 内置工具验收

2026-12-20 · [设计](../design/Vibe-Skills-D26-D30.md) · [使用说明](../guide/mcp.md) · [脱敏数据库摘录](dsh-skills-d30.json)

## 部署结论

Vibe 提供默认包、系统专属版、业务运行与字典。DSH 安装插件并按会话回读。现有 Git 和 WeKnora 分别提供代码及文档依据。原型用过单独的 HTTP 测试字典，已移除该进程、客户端、配置文件和部署项。下列结果均取自改造后的内置方案。未部署到生产，未修改日常 DSH 插件或业务库。

## 本机真实 DSH Web

临时配置运行 DSH Web 0.2.2-rc.5，模型界面显示 DeepSeek-V4.1-Flash High。安装 Vibe-Plugin-0.5.0-rc.2.enterprise.7-universal.zip，SHA256 为 0bde99a8930398a1498823ec0031b053b7f7513492085a1433d0bc0a599578f2。使用合成 MES、WMS 和空白临时数据库。系统需求 Skill #6 指定查询动作及字段，未预置所查编号和释义。未启动独立字典服务，未接入实际企业知识库或真实业务仓库。

1. 在工作台新增 bom_dict，仅勾选需求分析。人工填写 required_qty 对应的编号 VB-IN-7329 和合成工单需用量定义，发布 R1。
2. 从「AI 新建需求」发起。插件已回读独立会话内容。实际回答给出 VB-IN-7329 和“合成工单的计划需用数量，零用量条目不产生缺口”，继续询问按订单还是工单检查。Vibe 同一运行记录 success，R1，101 毫秒。
3. 工作台暂停后显示 R2 已暂停。回到同一 DSH 会话明确要求再查一次，返回“本次运行未获授权或工具已撤销”。同一运行追加 denied，100 毫秒。拒绝记录不写未经授权的别名。WMS 授权为零，业务记录为零。没有提交需求。
4. 完成脱敏取证后停用临时环境。复验可在具备测试用模型凭据的本机执行 `VIBE_TEST_DICTIONARY=1 bash scripts/test-skill-library.sh live`，再按[配置示例](../guide/mcp.md)从工作台录入全新编号。脚本只准备测试系统和访谈规则，退出时清理临时配置与数据库。

## 自动化与边界

| 检查 | 验证内容 |
|---|---|
| npm run check、npm run test:skills | 类型与脚本、五包、会话隔离、回读、试用、知识问答及连接 |
| npm run test:skill-library | 空系统、五包管理、按系统授权、版本冲突、并发、跨登录拒绝、停用与重新发布、限额、原版本保存及审计 |
| npm run test:requirement-managed、npm run test:stage-contract | 五阶段通过 Vibe 内置字典查询。合成 Git 仓库实际完成本地提交。模拟 Agent、评审模型和编码自测结果，覆盖提交确认、成果来源、重新测试和采纳 |
| bash scripts/test-skill-library.sh knowledge | 模拟 WeKnora 的接口测试，含凭据轮换、权限、来源与检索范围、变更和撤权。未连接企业知识库 |
| bash scripts/test-skill-library.sh legacy-stages、bash scripts/test-skill-library.sh guards | 原业务角色、来源、范围、确认与登录保护 |
| node tests/testing-session.mjs --session-only、node tests/development-review.mjs、node tests/release-plan.mjs | 测试会话、评审阻断和发布选择回归。未执行原生测试命令 |

上述检查通过。另以 VIBE_TEST_NO_DICTIONARY=1 分别复验需求和四阶段会话，在没有字典的系统验证上下文无工具授权、主动查询被拒、业务成果可正常提交且无工具来源。首次空配置四阶段测试在详细设计后出现本机 ECONNRESET，测试客户端关闭本地 HTTP 连接复用后完整重跑通过。未改产品网络设置，首次断连根因未确定。五个内容包及合集均通过解包和校验，实测插件内 55 个项目文件与工作区一致。真实模型按钮仅复验需求分析。其余四个阶段本轮为会话集成测试。D25 记录的 macOS 自测隔离限制仍未完成复验。完整生产验收还需在原生端使用获准的 Git 与 WeKnora 测试数据完成真实业务链路。
