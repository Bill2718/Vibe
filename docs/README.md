# Vibe 文档

[项目首页](../README.md) · [English](../README.en.md) · [验收截图](acceptance/README.md)

[2026-12-20 全流程复测](acceptance/qa-20261220/retest.md) · [逐页评价与操作记录](acceptance/qa-20261220/pages.md) · [修改方案](acceptance/qa-20261220/plan.md)

第一次使用可从[本机示例](getting-started.md)开始。已有团队服务时，直接[安装桌面插件](plugin-install.md)。下方按任务查阅，设计稿和历史验收记录单独列出。

## 部署和升级

| 场景 | 操作手册 |
| --- | --- |
| 已有 Dist 或准备直接下载 | [下载发布包](https://github.com/Bill2718/Vibe/releases) → [校验、填写配置、部署与升级](one-click.md) |
| Windows 开发机双击打包 | [安装工具、交付服务端和插件](windows-dist.md) |
| 下载源码后自己打包 | [构建 Dist](build-dist.md) → [同一套部署流程](one-click.md) |
| 核对配置、手工执行 Helm 或排障 | [配置模板](../deploy/offline/vibe.env.example) · [手动部署](dist-deployment.md) · [生产 YAML](../deploy/examples/vibe-dist-prod.example.yaml) |
| 维护版本和可选交付物 | [发布验收与补丁](../CONTRIBUTING.md#服务端离线发布) · [导入成品镜像](offline-nginx.md) |
| 其他运行环境 | [Docker Compose 与 DSH](deployment.md) · [联网构建 Node 镜像](kubernetes-from-clone.md) · [旧版 K8s 镜像包](kubernetes.md) |
| 数据与运维 | [迁移和交接](migrations.md) · [Git 任务](git-operations.md) · [企业知识库与问答](guide/enterprise-knowledge.md) · [双插件验收](acceptance/dual-knowledge.md) · [看板读取](queries.md) |

## 使用工作台

| 任务 | 阅读 |
| --- | --- |
| 在本机启动或停止，找到管理员账号 | [快速开始](getting-started.md) |
| 建立自己的系统，分配人员，下载并同步代码库 | [系统、角色与 Git](guide/administration.md) |
| 设置五个阶段的 Skills、启停与试用记录 | [Skills 管理](guide/skills.md) |
| 管理知识授权、公共问答和查看正式运行记录 | [企业知识库](guide/enterprise-knowledge.md) |
| 查某份报告依据的需求版本，登记修复与复测 | [版本与交付](guide/workflow.md) |
| 从 DSH 会话新建需求、局部修订、查询和提交 | [需求会话](guide/requirement-session.md) |
| 写需求、编辑测试项表格、粘贴截图或上传文件 | [文档与附件](guide/editor.md) |
| 在 DSH 中结合指定需求、知识库和个人 Git 副本提交方案 | [方案会话](guide/design-session.md) |
| 在表单中生成和检查五章方案 | [方案设计助手](guide/design-analysis.md) |
| 在 DSH 中起草开发设计、编码、自测、提交并登记 | [开发会话](guide/development-session.md) |
| 从方案编写详细技术设计，确认设计后自动规划、编码和自测 | [代码开发助手](guide/development.md) |
| 结合文档和代码设计测试项、执行测试与回填报告 | [系统测试助手](guide/testing.md) |
| 先安排调研，再维护阶段日期和查看延期 | [排期与甘特图](guide/scheduling.md) |
| 更换端口、备份数据或排查启动失败 | [本机配置与排查](operations.md) |

## 阅读代码

| 任务 | 阅读 |
| --- | --- |
| 理解 DSH、管理服务、数据库和 Git 的关系 | [系统架构与数据模型](architecture.md) |
| 追踪一次提交，理解版本冲突和接口错误 | [管理 API](management.md) |
| 找到改动入口，构建编辑器，运行回归测试 | [开发与贡献](../CONTRIBUTING.md) |
| 核对桌面截图、功能范围和未验证项 | [验收记录](acceptance/README.md) |
| 确认数据边界，准备脱敏的问题报告 | [数据与安全](../SECURITY.md) |

## 设计资料

[历版产品、Skills 与知识库设计稿](design/README.md) · [管理版 0.4 验收记录](acceptance/management-0.4.md)

[DSH 原生 Session 与共享服务评审](review/dsh-flow/review-v2.md) · [早期三阶段演练](review/dsh-flow/index.html)

[桌面界面评审](review/README.md) 和 [阶段时间管理方案](schedule/README.md) 保留了设计过程。评审稿和原型中的数据可能与当前示例不同。

## 另行开发的扩展（管理版默认关闭）

[使用企业知识库进行 AI 需求分析](guide/requirement-analysis.md)。手工编辑仍可独立使用。
