# Vibe 与 WeKnora 双插件验收

## 本机真实知识库查询

在 macOS 的 DSH 桌面端同时启用 Vibe 0.5.0-rc.2.enterprise.11 和 WeknoraCliPlus 0.1.0-shared.2，使用 DeepSeek V4.1 Flash 查询本机部署的 WeKnora。需求、方案、详细设计、代码开发和测试各发起一次查询，每次均从指定库返回 5 条结果。本轮仅验证检索，未执行完整交付流程。

## 隔离环境验证

在 macOS arm64 使用 DSH 0.2.2-rc.5 Web 宿主、Chrome、独立 DSH 配置和临时 PostgreSQL 验证。测试使用 Vibe 服务端迁移 032、Vibe 插件 0.5.0-rc.2.enterprise.11 和 WeknoraCliPlus 0.1.0-shared.2。未连接企业知识库，未更改日常 DSH 配置。

### 实测结果

| 检查 | 结果 |
| --- | --- |
| 解压 Vibe 插件包并执行安装检查 | macOS arm64 安装、升级、Skills 和运行依赖通过 |
| 真实 DeepSeek 模型与两个插件安装包 | 从「知识问答」和「AI 新建需求」分别发起查询。两次均按“工单知识”找到共享库，检索仅传 shared-mes，读取 dispatch-doc。页面出现检索返回的 GK-7285 和仅在原文中提供的“整单复核” |
| 可重复的需求提交测试 | 真实 DSH 工具执行，固定模型响应。检索后无自动写入。新建草稿，经独立“提交需求”消息确认后，API 回读引用文档 ID 为 dispatch-doc |
| 权限、版本与范围 | 未定位、同名、空范围、跨库、未命中文档、角色撤销、退出登录和配置变化均有拦截测试。暂停阶段检索仍允许无引用业务提交 |
| 业务成果 | 按需求、方案、开发设计、开发、测试、修复和复测回读七条记录。使用合成引用，验证存储与展示契约。交付测试还实际复现失败、修复和复测 |
| 升级 | 事务内重建旧凭据表并执行迁移，检查凭据表移除、旧文件绑定暂停、历史引用保留。使用临时库，不触及生产数据 |

WeKnora HTTP 服务由本机合成接口提供，覆盖个人库、共享库、按库检索和文档读取。真实 WeKnora 实例的凭据、网络、共享权限、索引质量和 Windows 桌面宿主未验证。真实模型用例验证问答和需求检索，其他阶段使用契约与回归测试。服务器记录的引用来自客户端，不是原文真实性证明。

## 复跑

先准备项目依赖、PostgreSQL 命令行工具、Chrome 和 DSH。默认插件路径是同级 WeknoraCliPlus 已构建目录。也可以将 VIBE_WEKNORA_PLUGIN 设为插件 tgz 的绝对路径，VIBE_DUAL_PLUGIN 设为解压后 Vibe 插件的 plugin 目录。每次使用独立的临时服务和配置，默认服务端口 49773，可用 VIBE_DUAL_PORT 调整。

```sh
npm run check
npm run test:knowledge
npm run test:skills
npm run test:requirement-managed
npm run test:stage-contract
npm run test:first-delivery
npm run test:handoff
npm run test:skill-library
npm run test:dual-knowledge
```

阶段契约测试中的编码执行结果为模拟值。真实模型测试另运行 `VIBE_DUAL_LIVE=1 npm run test:dual-knowledge`，需要 DEEPSEEK_API_KEY 且会使用模型额度。该模式仍使用合成知识服务，避免发送企业资料。
