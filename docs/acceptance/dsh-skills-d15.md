# D15 需求分析正式业务验收记录

2026-12-19 · 本机 DSH Web 0.2 · DeepSeek-V4.1-Flash High · Vibe 0.5.0-rc.2.enterprise.4 候选版

## 本次观察

在本机临时 DSH 配置中安装候选 ZIP 内的插件，使用临时 PostgreSQL 库和两个合成系统。工作台从实际业务按钮发起，未向日常系统发布。临时管理员、会话地址及登录信息不放入记录。

| 步骤 | 观察 |
|---|---|
| MES 系统专属版 #6 | 点击 AI 新建需求，输入车间班长希望开工前知道物料是否齐套。模型先询问按订单还是工单，符合替换后的访谈规则 |
| 新建及预览 | 选择工单，按 BOM 和已发数量计算。预览含需 10 已发 8 显示缺 2、需 10 已发 10 显示齐套两例，提示尚未提交 |
| 提交 | 独立发送“提交需求”。模型返回 MES-0001 V1，工作台列表显示工单齐套检查。打开详情显示 Skill #6 和摘要前缀 4ceb237b0a76 |
| AI 编辑需求 | 从详情打开编辑，识别 V1，要求只改标题。预览保留原两例。独立确认后列表显示 MES-0001 工单开工前齐套检查 V2。数据库比对两版 doc 完全相同 |
| WMS 默认版 #1 | 切换系统后点击 AI 新建需求。模型识别 WMS 已有需求 0 条。Skills 管理显示跟随默认 #1、插件已回读，摘要 24fa1a7eef17b7a76ca4aa610e6ded9d6856f9d4e64eb31f039574cba554badd，未提交 WMS 需求 |

## 复核与收尾

[脱敏记录](dsh-skills-d15.json)来自 3 次真实运行。两次 MES 成果均匹配提交回执，WMS 无成果。新建和编辑装配不同文件，正文摘要不同。已检查临时端口无监听，删除此次临时库和 DSH 配置。断线前使用的插件 ZIP 校验通过，SHA256 为 aec89bdf4bbe6f7a7da0afead6ef9605cf214d2000a8955d1dcad4645ed8a42e。五单包和合集通过 SHA256SUMS。

- npm run check、npm run test:skills、npm run test:skill-library、bash scripts/test-skill-library.sh guards、npm run test:requirement-managed、node tests/document.mjs、node tests/release-plan.mjs 通过。暂停同时标记存量未完成运行已停止。恢复默认、版本固定、重复确认、并发、失权和曾经暂停的旧运行由自动化验证。
- 正式插件经本地 HTTP 代理、真实 API 和临时 PostgreSQL，模拟首次成功后返回 502，重放完全相同的请求，只产生一条成果。表单传入、修改失败和知识补查失败后旧预览作废、正文不变重新预览、检索号和提交号分离通过。使用模拟 WeKnora。另以 DeepSeek Harness 二进制的 ELECTRON_RUN_AS_NODE 模式执行同一测试通过。
- bash scripts/test-skill-library.sh knowledge 通过全部 API 用例。完整浏览器复测的 Chrome 启动 SIGABRT，独立原生 DSH 启动在 macOS RegisterApplication 退出 134，未通过 GUI 验收。真实 Web 结果不替代原生桌面，独立模型服务仅用合成数据。保留默认关闭，不替换日常插件，不作生产放行。
