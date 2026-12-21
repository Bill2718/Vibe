# Vibe Skills 第二批 D1～D3 验证记录

**2026-12-19 · 代码起点 fe41506 · 候选插件 @vibe/workbench 0.5.0-rc.2.enterprise.2**

**结论**　正式插件代码已完成五入口改造。在本机 macOS 的 DSH Web 0.2.2-rc.5 上，用解压后的 ZIP 同时点击两个系统的“AI 新建需求”，已验证首次 context 读取、并发隔离及模型请求组装。可以推进默认包和版本服务开发。原生桌面仍需补验，尚未达到生产切换条件。

## 实测证据

[逐条记录](dsh-skills-d3.json)保留本轮合成标记、测试运行号、会话号、摘要、提供方与请求顺序。未采集个人业务数据。

| 项目 | 结果 |
|---|---|
| 单插件 | 测试配置只安装一个 Vibe 工作台插件。独立的本地模型适配器仅响应模型请求。关闭旧分析桥、开启原生会话，5/5 入口均由 vibe-workbench 提供，可回读且允许用户调用 |
| 真实按钮 | 两个浏览器窗口各从 DSH 侧栏打开 Vibe 工作台，分别选 MES 和 WMS，点击 AI 新建需求。每个会话均为 1 轮 2 步。未手输斜杠命令 |
| 并发 | 同一 DSH 进程 33033，同一账号和需求目录。测试服务收到两个不同系统的正文读取后才一起放行，单请求等待超过 12 秒会失败 |
| MES | 版本 1.0.1，工具消息只出现 VB3-MES-ea760ca3 |
| WMS | 版本 1.0.2，工具消息只出现 VB3-WMS-21d4656d |
| 防止假阳性 | 首条请求不含正文标记。第二条请求的工具消息要与系统、运行号、实际提供方、版本、随机标记及服务端摘要一致。五个名字能够显示或客户端打开成功均不足以通过 |
| 自动化回归 | 20 轮三会话共 60 次固定版本回读，另测错误入口、作用域、正文、运行绑定、撤权、取消、旧服务和开关组合。该组使用模拟注册表，不计入真实页面点击数 |
| 打包 | 安装器临时配置安装、重复安装、依赖与五入口自检通过。逐文件对照 ZIP 内插件与仓库源码一致。归档哈希见 JSON |

## D1 接口约定

五阶段依次对应 req、design、devDesign、dev、test。入口分别为 vibe-requirement、vibe-design、vibe-detailed-design、vibe-development、vibe-testing。详细设计本批只指引进入既有开发设计流程。系统管理员未接入新协议时继续走原路径。

| 调用 | 约定 |
|---|---|
| GET /vibe/api/me | 系统对象的 requirementSkillProtocol 缺省表示旧流程，1 表示接入。未知协议或运行期间切换协议均提示重新检查，不回退本地正文 |
| POST /vibe/api/systems/{sid}/skill-runs | 插件发送 sessionId、skill、action（new 或 edit）、record、base。服务端必须以当前登录态检查用户、系统、角色和编辑对象，原样回传目标并附 sid、uid、runId、version、sha256 |
| POST /vibe/api/systems/{sid}/skill-runs/{runId}/requirement | 请求含 sessionId。服务端应核对该运行的完整身份、有效期、撤回状态与固定版本，返回 runId、version、content。摘要按正文 UTF-8 字节计算 |
| POST /vibe/api/requirement-session/cancel | 工作台打开失败、超时或消息发送失败时通知插件，按当前身份、系统与会话号释放本机绑定。正式服务还需实现服务端过期清理 |
| 读取结果 | 在实际 Agent 内临时注册提供方，使用相同作用域回读并核对，读取结束释放。需求 context 返回 skill 和 skillSource。未加载的 Agent 不能提前执行其他需求动作 |

本次最小服务只实现合成新建场景。正式服务尚未提供上述版本接口。新协议试点暂时禁止通过旧接口提交正式记录，旧流程不受此限制。下一步须补授权、持久化、回执、实际提交和编辑联测。

## 复核与复测

- 运行 `npm run check` 和 `npm run test:skills` 复核代码、注册开关和失败路径。
- 运行 `node tests/skill-button/check.mjs docs/acceptance/dsh-skills-d3.json` 复算本轮证据。该命令不重新操作页面。
- 新一轮实测可用 [最小服务](../../tests/skill-button/service.mjs) 与 [模型适配器](../../tests/skill-button/model.mjs)。在临时 DSH Web 配置安装解压的 plugin，设置 VIBE_SESSIONS=1、VIBE_ANALYSIS=0，VIBE_SERVER_URL 指向本机服务。服务设置 VIBE_PORT 和 VIBE_TEST_PAIR=1。DSH 设置实际 VIBE_WEB_PORT 和 VIBE_BUTTON_LOG，测试补丁仅挂载该适配器并将 agent-default-model 设为 vibe-button-test / context-check，禁用外部模型。双窗口按上表操作，按 JSON 中的 service 和 model 两组事件复核。
- 本机未修改日常 DSH 插件。独立 Electron 测试实例退出码 134，CLI 不能直接启动 desktop 配置。PostgreSQL 初始化的共享内存申请被拒，自动化 Chrome 启动退出，最终通过可用浏览器完成真实按钮操作。未运行依赖这些环境的全量套件，未调用真实 DeepSeek 模型。需在可正常启动的原生桌面再次验证安装、登录态转发和两个业务按钮。

对应[第二批执行计划](../design/Vibe-Skills-Batch-2-v1.2.md)。本次仅覆盖 D1～D3，不包括五个独立业务包、Skills 管理界面和正式服务发布。
