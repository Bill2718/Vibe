# Vibe 文档

[项目首页](../README.md) · [English](../README.en.md) · [验收截图](acceptance/README.md)

当前文档对应管理工作台 **0.4.0**。第一次接触 Vibe，建议用[示例环境](getting-started.md)打开 EAM-0001，先追溯一次测试，再选择下表中的任务。

## 部署和升级

[独立 Web 服务与 DSH 插件](deployment.md) · [数据库迁移与人员交接](migrations.md) · [Git 任务](git-operations.md) · [看板读取](queries.md) · [管理版验收](acceptance/management-0.4.md)

## 使用工作台

| 任务 | 阅读 |
| --- | --- |
| 在本机启动或停止，找到管理员账号 | [快速开始](getting-started.md) |
| 建立自己的系统，分配人员，下载并同步代码库 | [系统、角色与 Git](guide/administration.md) |
| 查某份报告依据的需求版本，登记修复与复测 | [版本与交付](guide/workflow.md) |
| 写需求、编辑测试项表格、粘贴截图或上传文件 | [文档与附件](guide/editor.md) |
| 按所选需求版本和本地代码生成五章方案 | [方案设计助手](guide/design-analysis.md) |
| 从方案编写详细技术设计，确认设计后自动规划、编码和自测 | [代码开发助手](guide/development.md) |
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

[桌面界面评审](review/README.md) 和 [阶段时间管理方案](schedule/README.md) 保留了设计过程。评审稿和原型中的数据可能与当前示例不同。

## 另行开发的扩展（管理版默认关闭）

[配置桌面 DSH、授权 DeepSeek 读取 Git 并采用富文本建议](guide/requirement-analysis.md)。手工编辑仍可独立使用。
