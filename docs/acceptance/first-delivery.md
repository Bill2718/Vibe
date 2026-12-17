# 第一条新需求隔离验收

另见[实际 DSH 桌面五账号验收](desktop-pilot.md)。下文记录自动化复验及早期 RC1 结果。

## 复验方法

此独立 Node 验收脚本通过测试适配器调用 headless，不验证桌面原生会话或 AIHub 登录。桌面内置建库不使用此适配器。

在 macOS Apple Silicon 上准备 Node.js 24、pnpm 10、Git、PostgreSQL 客户端和服务工具、Chrome、DSH 及获准的 headless 模型配置。使用独立 DSH_HOME，按下列步骤仅分析仓库自带的合成工单项目。会产生模型调用费用。

```sh
npm ci --include=dev
npm run package:plugin
work=$(mktemp -d)
unzip -q output/first-delivery/Vibe-Plugin-0.5.0-rc.2.native-session.1-universal.zip -d "$work"
bash scripts/test-first-delivery-fixture.sh "$work/orders"
VIBE_FIRST_DELIVERY_SOURCE="$work/orders" \
VIBE_FIRST_DELIVERY_PLUGIN="$work/Vibe-Plugin-0.5.0-rc.2.native-session.1-universal/plugin" \
VIBE_FIRST_DELIVERY_AI=1 VIBE_FIRST_DELIVERY_BROWSER=1 npm run test:first-delivery
```

不指定 `VIBE_FIRST_DELIVERY_PLUGIN` 时，可用 `VIBE_FIRST_DELIVERY_GRAPH` 指向同一来源提交的 UA 领域图，仅重放发布和后续步骤。关闭 AI 选项会跳过业务模型澄清，关闭浏览器选项会直接调用插件交付执行器。服务默认端口 4893，可用 VIBE_FIRST_DELIVERY_PORT 指定。插件模式还在 127.0.0.1:19439 启动临时 Git 服务。测试结束后停止临时服务和数据库，在 .local 保留隔离数据供核对。

## 验收范围

- 建库使用本机 Git 远端。管理员的执行器领取任务、下载、生成、校验并发布。服务端使用独立 PostgreSQL。未配置 WeKnora，未使用生产账号、仓库或真实用户数据。
- 业务账号的 me 响应不含仓库。可选 AI 检查在独立空目录中只向模型提供新需求和业务规则。正式提交的需求、方案、开发设计及两次代码修改使用固定验收内容，保证失败和修复可复现。
- 开发和测试分别登录。先验证未交付被阻断，再确认推送、独立检出核对，运行 macOS 沙箱中的 Node 断言。首次遗漏已完成工单，修复后复测。核对两份报告各自绑定的 SHA、开发记录和完整上游版本。
- 浏览器交付模式通过 Playwright 把本机端点接到真实插件执行器，远端 API、Git 推送、独立取件均实际执行。初始化清单的浏览器用例模拟本机预检，测试报告的浏览器用例模拟会话返回。原生测试工具单独验证登录态、撤权和提交绑定。以上分段验收仍需在正式桌面环境用不同岗位连续操作复核。

## 2026-12-17 实跑

从解压的 darwin-arm64 插件包调用内置 UA，通过独立的 DSH headless 环境生成合成工单仓库的结构图和领域图。结构图 6 个节点、10 条关系。领域图 10 个节点、9 条关系。两个产物均对应提交 `3eeb89d4867d3f4753f008d2007ffe41ab2d6e6c`。

使用这份领域图和来源仓库运行验收脚本，退出状态为 0。服务实际发布图谱，业务角色检索后提交需要图谱凭据的需求。开发端使用产品交付执行器推送到本地 bare 仓库，测试端通过同一执行器核验和创建独立副本。macOS 测试沙箱执行真实 Node 断言，得到首次失败和修复后复测通过。两次报告均关联各自的开发记录和提交。临时环境未使用生产仓库或生产账号。


### 管理员自动建库和岗位交接

用 0.5.0-rc.1 打包流程从固定提交构建 UA，解压后无需外部 UA 路径和 graph-worker.json。首轮真实执行器初始化耗时 153 秒，发布 V1，包含 3 个领域、3 条流程、11 条规则。不同轮次的模型输出有差异，节点数不作为固定验收值。

使用该版本的检索结果，真实 DSH 模型主动提出需澄清未完成状态范围，并列出切换全部仍限定授权车间、越权工单不可见、无权限返回空列表。业务分析调用未提供 Git 地址、提交或源码。候选版本中使用隔离的 headless 配置，现有桌面默认凭据未修改。

Chrome 分别登录开发和测试账号，首次及修复两轮均完成交付确认、核对提交、从详情开始测试并绑定正确的开发记录。报告读取、预览、采用与防止覆盖人工修改通过 `npm run test:testing` 单独检查。常规检查包括 `npm run test:all`、`npm run test:knowledge`、`npm run test:development` 和 `node tests/development-session-guards.mjs`。

第二次独立生成耗时 194 秒，得到 3 个领域、3 条流程和 9 条规则。再次点击更新时提交未变，任务返回「代码无变化」，知识版本保持 V1。两次结果都能支撑车间隔离和状态筛选，需要在业务试点中进一步评估规则覆盖率。候选包仅供 macOS Apple Silicon 验收，未发布到外部。
