# 快速开始

[文档目录](README.md) · [项目首页](../README.md)

只使用浏览器时，准备 Node、npm、PostgreSQL 工具和 curl，运行 `npm ci`、`npm run start:web`，访问 [独立 Web](http://127.0.0.1:4671/vibe/)。初始账号在 `.local/access.txt`，用 `npm stop` 停止。独立服务无需 DSH。已有业务数据请先按[迁移说明](migrations.md)备份。

下文介绍本机 DSH 示例和联合开发环境。服务器部署以及连接已有服务器见[部署指南](deployment.md)。

## 1. 准备环境

以下路径在 macOS 上验证。使用普通系统用户，在较短的本机目录中解压或检出源码，进入包含 `package.json` 的目录。过长的路径可能超出 PostgreSQL 的 Unix 套接字路径限制。

| 组件 | 用途 | 验证环境 |
| --- | --- | --- |
| Node.js 和 npm | 安装依赖，直接运行 TypeScript 服务 | Node.js 24.14.1，项目约束 `>=24.12 <25` |
| PostgreSQL | 启动脚本在本机创建独立数据目录 | 18，需有 `initdb`、`pg_ctl`、`psql`、`createdb` |
| Git | 在 DSH 桌面插件中下载个人副本 | Git 2.54 |
| curl | 检查服务 | 系统自带版本 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 和 pnpm | 加载 DSH Web 插件 | `@deepseek-ai/dsh@0.1.0-rc.7`、pnpm 10 |
| 桌面浏览器 | 访问工作台 | Google Chrome，浏览器自动化也使用本机 Chrome |

在当前终端检查这些工具是否可用。

```sh
node --version
for tool in npm curl pnpm dsh initdb pg_ctl psql createdb; do
  command -v "$tool" || echo "缺少 $tool"
done
```

若仅缺少 DSH 或 pnpm，可按上表版本安装缺少的工具。已有其他版本时先核对当前环境，避免覆盖正在使用的全局工具。

```sh
npm install --global pnpm@10 @deepseek-ai/dsh@0.1.0-rc.7
```

## 2. 启动示例

```sh
npm ci
npm run demo
```

`npm ci` 使用锁文件安装依赖，自动构建 BlockNote 编辑器。启动脚本会初始化 PostgreSQL、注册本地插件并启动两个服务。首次使用需要能获取依赖。

本机 PostgreSQL 默认使用数据目录下的 `socket`。解压路径较深或含多字节字符、套接字全名超过 103 字节时，启动脚本自动创建仅当前用户可访问的临时短目录，仍只接受本机套接字连接。数据库与附件留在原位置，重复启动会复用运行中的数据库，正常执行 `npm stop` 后会清理空的临时目录。自备数据库连接不需要此设置。

1. 进入 [工作台](http://127.0.0.1:4691/vibe/) 或 [DSH 中的工作台](http://127.0.0.1:4690/?vibe=1)。DSH 初次使用可能显示说明和模型设置，可选「稍后配置」。
2. 在本机打开 `.local/demo/access.txt`，用其中的账号和初始密码登录。密码修改后该文件不会更新。
3. 选择 **设备运维系统 · 示例 → 需求管理 → 成果**。初次创建时有四条需求。若看到登录页但没有示例，请确认端口为 `4691` 或 DSH 的 `4690`。

![初始化示例后，成果看板显示四条设备运维需求](guide/demo-board.png)

## 3. 用一条工单验证版本和日期

| 操作 | 预期结果 |
| --- | --- |
| 点击 EAM-0001 的「通过」，在「历次记录」选「第 1 次」 | 第一次未通过，原因是刷新后恢复了默认筛选。切回「第 2 次」可看到修复后的结果 |
| 回到列表，点击该行需求 V2，打开「版本对比」 | V2 增加刷新后保留筛选条件的要求。原来的 V1 仍能打开 |
| 切换到「甘特图」，点击 EAM-0002 的代码开发阶段 | 首次初始化当天显示逾期 2 天。可在右侧对照计划和实际时间 |
| 切换到质量管理系统 | 超级管理员仍拥有系统管理、需求、设计、开发和测试权限 |

示例由 [example.mjs](../scripts/example.mjs) 创建，包含模拟 Git 提交和业务报告，示例仓库地址用于展示配置。计划日期相对首次初始化日生成，之后不会每天重置。已有数据会保留，部分展示截图补录了更多阶段时间。

## 4. 停止示例，建立自己的系统

```sh
npm run demo:stop
npm start
```

打开 [空白工作台](http://127.0.0.1:4670/vibe/) 或 [DSH 入口](http://127.0.0.1:4670/?vibe=1)。使用 `.local/access.txt` 中的初始账号。初始账号 `admin` 在所有系统拥有全部阶段权限。请按[角色与仓库指南](guide/administration.md)为其他成员分配角色。

在同一源码目录运行 `npm stop` 停止空白实例。若需排查连接、备份或修改端口，见[本机配置与排查](operations.md)。
