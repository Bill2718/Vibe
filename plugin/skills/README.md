# Vibe Skills

| 技能 | 用途 |
| --- | --- |
| vibe-requirement | 需求澄清、需求文档、验收标准 |
| vibe-design | 结合需求版本和授权代码编写五章方案 |
| vibe-development | 开发设计、独立评审、编码计划、自测与交付 |
| vibe-testing | 根据开发记录准备测试项、执行测试和整理报告 |

每个目录的 SKILL.md 是入口。保留 references、scripts 和 session.md 的相对位置。开发技能的 discover.mjs 使用 TypeScript 6.0.3，脚本使用 Node.js 24。

## 在 DSH 中使用

从 GitHub Releases 下载 Vibe-DSH 完整集成包。进入解压后的项目根目录，运行 npm ci，然后执行以下命令链接桌面插件。

```sh
dsh plugin --profile desktop add "link:$PWD/plugin"
```

配置 VIBE_SERVER_URL 指向同版本 Vibe 服务，桌面设置 VIBE_ANALYSIS=1 与 VIBE_SESSIONS=1 后重启。保留 plugin、editor、server 之间的目录结构。部署步骤和角色授权详见完整包中的 docs/deployment.md 和 docs/guide。

Vibe-Skills 精简包用于阅读、复用技能或更新同版本插件的 plugin/skills 目录。它不包含宿主工具、模型服务和业务接口。需求、方案和开发提供原生会话。系统测试通过复制依据进入项目会话，结果在工作台预览后登记。
