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

默认同时交付 Linux AMD64 一键部署完整包、旧版 Dist 补充包、仅含 `deploy.sh` 的脚本补丁与外层 SHA256SUMS。外网准备应用依赖，内网使用企业 Nginx 基础镜像封装后推送 Harbor。大小随版本变化，首版约 67 MiB。

1. 从本次发布的源码提交构建，在具备 Docker Buildx、Git、Helm 3、zip 和 shasum 的联网构建机上执行 `bash scripts/package-offline.sh`。新构建使用唯一的 IMAGE_TAG，同一提交再次发布可用 `VIBE_OFFLINE_TAG` 指定新标签。仅在需要备用成品镜像时设置 `WITH_NGINX=1`。
2. 检查 `output/Vibe-dist-…-amd64.zip` 包含 `deploy.sh`、空白 `vibe.env` 和 `vibe.env.example`、`dist-deployment.md`、`vibe-dist-prod.example.yaml`、Dockerfile、dist.tar.gz、IMAGE_TAG、Chart 和内部 SHA256SUMS。不要打包生产凭据。
3. 执行 `bash tests/one-click.sh 路径/Dist包.zip` 检查一键部署流程（模拟远端服务）。在空目录解压并校验，按[部署手册](docs/dist-deployment.md)用预先准备好的 Nginx 镜像禁网构建。使用测试配置验证 Helm 渲染，再从仓库根目录执行 `VIBE_IMAGE=本地镜像标签 bash tests/offline-nginx.sh`。测试机需预装脚本使用的 PostgreSQL 和 Node 客户端镜像。
4. 用补充包 `Vibe-one-click-addon.zip` 在旧版 Dist 的干净解压目录验证 `./deploy.sh --check`。它只包含启动器、配置模板和说明，不含应用和 Chart。确认两个 ZIP 中的 vibe.env 与空白模板一致，提醒用户解压时保留已有配置。
5. 将三个 ZIP 和打包脚本生成的外层 `SHA256SUMS` 上传到对应提交的 GitHub Release。更新 README 的完整包、补充包、脚本补丁、校验文件和版本说明链接，回下载核对校验值。保留历史版本和原始校验文件。
