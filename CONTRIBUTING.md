# 参与开发

[项目首页](README.md) · [架构与源码导航](docs/architecture.md) · [管理 API](docs/management.md)

先从[本机安装](docs/getting-started.md)准备依赖。需要查看预置数据用 `npm run demo`，需要自行建档用 `npm start`。修改代码前确认当前打开的是哪个实例。

## 开发循环

| 目录 | 修改后如何生效 | 对应验证 |
| --- | --- | --- |
| [web/](web/) | 普通 JS 与 CSS 由管理服务直接提供，刷新页面 | 看板、表单和视图切换 |
| [editor/](editor/) | `npm run build:editor` 后刷新 | 新文档、旧版本、粘贴截图、附件与表格 |
| [server/](server/) | 停止并重启对应实例 | 角色越权、版本并发、数据持久化 |
| [plugin/](plugin/) | 重启对应宿主与服务 | 侧栏进入、同源转发、返回 DSH |
| [scripts/](scripts/) | 用独立目录和端口复验 | 首次初始化、再次启动和停止 |

`npm ci` 自动执行 `prepare` 构建编辑器。
从源码运行 `npm start` 或 `npm run start:web` 时也会重新构建，复用已有依赖的干净目录无需手工生成文件。不要直接修改生成的 `web/editor.bundle.*` 或 `web/editor-chunks/`。项目用 npm 安装应用依赖，DSH profile 的插件链接由 pnpm 管理。不要在项目根目录生成第二份包管理器锁文件。

## 测试

在项目根目录执行完整检查。

```sh
npm run check
npm test
```

`npm run check` 运行 TypeScript 和 JavaScript 语法检查。`npm test` 构建编辑器、运行独立测试，然后由 [test.sh](scripts/test.sh) 在临时实例启动 DSH 和 PostgreSQL。需要本机 Google Chrome、空闲的 4680 和 4681 端口，以及足够空间完成 100 MB 文件往返。

`npm run test:analysis` 和 `npm run test:all` 都会执行知识库检查，默认端口为 4797。并行验证时可给其中一组指定独立端口，例如 `VIBE_KNOWLEDGE_PORT=49552 npm run test:analysis`。双入口测试会验证同一端口不能在两个数据目录间混用，长路径测试会验证本机 PostgreSQL 的私有通信目录、重启回读与停止清理。

完整管理回归运行 `npm run test:all`，包括[双入口](tests/entry.mjs)、[恢复](scripts/test-restore.sh)、[并发提交与异常恢复](tests/recovery.mjs)、[千条查询](tests/queries.mjs)和[仓库任务](tests/git-tasks.mjs)。另需 pg_dump、pg_restore 和端口 4895、4910、4911、4831。

仅验证文档数据结构或日期计算时，可先运行下面三个不依赖运行中服务的测试。

```sh
node tests/document.mjs
node tests/calendar.mjs
node tests/gantt.mjs
```

| 集成测试 | 重点 |
| --- | --- |
| [flow.mjs](tests/flow.mjs) | DSH、账号、系统权限、Git、四阶段成果、编辑器和附件 |
| [upload-limit.mjs](tests/upload-limit.mjs) · [check.mjs](tests/check.mjs) | 文件大小边界、下载一致性、重启后的记录和附件 |
| [schedule-api.mjs](tests/schedule-api.mjs) | 调研绑定、权限、修订冲突、回滚与历史 |
| [schedule-browser.mjs](tests/schedule-browser.mjs) | 初始化、排期、各阶段提交与复测 |
| [gantt-browser.mjs](tests/gantt-browser.mjs) | 读取前一项的复测数据，验证筛选、折叠、跨系统和只读行为 |
| [schedule-restart.mjs](tests/schedule-restart.mjs) | 再次重启后的时间、版本依据和快照 |

集成脚本会写入数据，有些依赖前序步骤。使用 `npm test` 串行运行，避免指向自己的工作实例。结束后临时数据会清理，截图位于 `.local/screens/`。浏览器测试会使用剪贴板。Git 回归使用本地测试仓库，私有远程认证需要单独核验。

## 提交修改前

- 说明用户能观察到的变化和复现步骤，标明测试环境、已通过的检查和未覆盖项。界面改动附使用虚构数据的桌面截图。
- 涉及写入时，覆盖同一用户重复提交、其他角色、其他系统和旧版本读取。涉及数据结构时，说明旧库如何升级与回退。
- 公开行为变化时，同步更新[使用指南](docs/README.md)。接口或数据模型变化时，对照[接口约定](docs/management.md)、[数据库迁移](server/migrations)和相关测试。
- 核对暂存内容，排除本机账号、日志、仓库副本、业务附件、输出包和生成文件。参见[数据与安全](SECURITY.md)。

## GitHub 手动预发布

[发布工作流](.github/workflows/release.yml) 合入默认分支后，在 Actions → Vibe release → Run workflow 选择 main。普通 push、PR 和标签不会触发。仅支持公开的 Bill2718/Vibe 和标准 Ubuntu Runner。保留 GitHub 默认的每仓库 10 GB 免费缓存上限，不提高额度，不使用 Actions Artifacts、付费 Runner 或外部 AI 服务。

- 默认仅演练。检查运行摘要中的候选标签、打包范围和 SHA256。演练结束不保留安装包，不创建标签或 Release。
- 需要交付时勾选「验收通过后创建 GitHub 预发布」。发布前在本机完成相关 DSH 集成测试，检查 README 固定版本链接和数据库升级说明。工作流不回写 main，不自动生成独立 DBA 升级脚本。
- 按当前 package.json 版本递增 offline 序号。服务端、插件分别与最近含相应 ZIP 的已发布版本比较。普通说明文档和测试变化跳过打包，包内文档会触发相应构建。未知路径、共享依赖或无法确认基线时保守重建。需要两个新包时勾选「强制重建服务端和插件」。
- 两类包在同一台机器上并行构建。服务端从检出目录和 GitHub 同提交源码 ZIP 分别构建并禁网验收，插件解压后验证安装、升级和解析器。发布说明链接到未变化的旧包，校验时使用各自所在版本的 SHA256SUMS。
- 发布前和草稿回下载校验后分别核对 main 提交。遇到新提交或校验失败即停止，可能留下未公开草稿。排查后从 main 重新运行，已有草稿占用的序号自动跳过。不会覆盖旧版本，也不会替换稳定版 Latest。

在本地用 `node tests/release-plan.mjs` 检查打包范围，用 `bash tests/release-publish.sh` 模拟发布失败和成功路径。两者都不会访问 GitHub。

在安装依赖的 Git 工作区执行 `npm run package:server` 可生成供研发人员使用的源码 ZIP。执行 `node tests/source-package.mjs` 比对默认产物与当前工作区的文件内容、中文路径、执行权限和摘要。使用自定义输出目录时可将 ZIP 路径作为参数传入。源码包不包含已安装的依赖，解压后执行 `npm ci`。

## 服务端离线发布

1. 按[源码打包](docs/build-dist.md)从干净的发布提交构建。默认只交付本次 `output/releases/<标签>/` 中的 Dist ZIP 和 SHA256SUMS。自定义 `VIBE_OFFLINE_OUT` 现在指向放置 ZIP 和校验文件的空目录，使用旧路径的流水线需同步调整。
2. 核对外层和包内 SHA256SUMS，执行 `bash tests/one-click.sh 路径/Dist包.zip`。该测试使用真实 Helm 渲染，模拟外部服务。按[手工部署第 3 步](docs/dist-deployment.md)禁网构建镜像后，执行 `VIBE_IMAGE=本地镜像标签 bash tests/offline-nginx.sh`。测试机需预装脚本中指定的 PostgreSQL 和 Node 镜像。
3. 下载对应版本源码 ZIP 到无 .git 的新目录，重复打包和验收。发布时仅上传清单内文件与 SHA256SUMS，回下载核对摘要。历史版本保留原始校验文件。

### 可选交付物

以下变量在调用打包脚本时设置，按需启用。

- `WITH_NGINX=1` 额外生成[含 Nginx 的成品镜像包](docs/offline-nginx.md)，本地需有对应 AMD64 基础镜像。
- `WITH_SHELL_PATCH=1` 额外生成仅含 deploy.sh 的补丁。先校验旧包和补丁，在旧版一键部署目录副本中只替换 deploy.sh，执行 `bash deploy.sh --check`。保留原配置、模板和应用。旧清单中的脚本摘要仍指向旧版。
- `WITH_LEGACY_ADDON=1` 为缺少启动器的早期 Dist 生成补充包。仅在无私有配置的新解压目录使用，禁止覆盖已填写的 vibe.env。
