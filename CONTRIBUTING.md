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

`npm ci` 自动执行 `prepare` 构建编辑器。不要直接修改生成的 `web/editor.bundle.*` 或 `web/editor-chunks/`。项目用 npm 安装应用依赖，DSH profile 的插件链接由 pnpm 管理。不要在项目根目录生成第二份包管理器锁文件。

## 测试

在项目根目录执行完整检查。

```sh
npm run check
npm test
```

`npm run check` 运行 TypeScript 和 JavaScript 语法检查。`npm test` 构建编辑器、运行独立测试，然后由 [test.sh](scripts/test.sh) 在临时实例启动 DSH 和 PostgreSQL。需要本机 Google Chrome、空闲的 4680 和 4681 端口，以及足够空间完成 100 MB 文件往返。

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

## 服务端离线发布

默认交付两个 ZIP 和一份外层 `SHA256SUMS`。完整包用于首次部署和应用升级，脚本补丁只替换 `deploy.sh`，不得覆盖用户配置。

1. 在安装了 Docker Buildx、Git、Helm 3、zip 和 shasum 的联网构建机上，从发布提交执行 `bash scripts/package-offline.sh`。同一提交再次构建可通过 `VIBE_OFFLINE_TAG` 指定新标签。只有需要兼容首版 Dist 或交付成品镜像时，才分别设置 `WITH_LEGACY_ADDON=1` 或 `WITH_NGINX=1`。
2. 以本次生成的 `output/SHA256SUMS` 为文件清单。确认 `Vibe-dist-…-amd64.zip` 中的 `vibe.env` 与空白模板一致，`Vibe-shell-patch.zip` 仅包含 `deploy.sh`，且与完整包中的脚本一致。不要上传历史残留文件或生产凭据。
3. 执行 `bash tests/one-click.sh 路径/Dist包.zip` 检查一键部署流程（模拟远端服务）。按[部署手册](docs/dist-deployment.md)禁网构建后，执行 `VIBE_IMAGE=本地镜像标签 bash tests/offline-nginx.sh` 验证应用。测试机需预装脚本使用的 PostgreSQL 和 Node 客户端镜像。
4. 在上一版一键部署目录副本中填入测试配置，替换补丁脚本，执行 `bash deploy.sh --check`，确认原配置未被修改。
5. 将清单列出的 ZIP 和 `SHA256SUMS` 上传到对应提交的 GitHub Release。同步更新 README 的完整包、补丁包、校验文件和版本说明链接，核对部署步骤。发布后从首页直链回下载并校验摘要。保留历史版本及其原始校验文件。
