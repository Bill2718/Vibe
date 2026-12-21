# Vibe Skills

| 技能 | 用途 |
| --- | --- |
| vibe-requirement | 需求澄清、需求文档、验收标准 |
| vibe-design | 结合需求版本和授权代码编写五章方案 |
| vibe-detailed-design | 详细设计入口，当前仅指引使用原开发设计流程 |
| vibe-development | 开发设计、独立评审、编码计划、自测与交付 |
| vibe-testing | 根据开发记录准备测试项、执行测试和整理报告 |

每个目录的 SKILL.md 是入口。保留 references、scripts 和 session.md 的相对位置。开发技能的 discover.mjs 使用 TypeScript 6.0.3，脚本使用 Node.js 24。

## 在 DSH 中使用

从 [GitHub Releases](https://github.com/Bill2718/Vibe/releases/latest) 下载 Vibe-Plugin 桌面包，本目录的候选插件注册五个 Skill 入口（旧发行版为四个），无需另行复制。管理员在用户的桌面配置中安装一次。新电脑请先从图标启动一次桌面 DSH，看到「新会话」和工作区后完全退出。进入解压后的固定目录执行以下命令。使用 Vibe-DSH 完整源码包时，先在根目录运行 `npm ci --include=dev`。

```sh
dsh plugin --profile desktop add "link:$PWD/plugin"
```

桌面插件默认开启分析和会话。从图标启动 DSH，首次在「连接 Vibe 工作台」填写同版本共享服务地址，点击「保存并连接」。保留 plugin、editor、server 之间的目录结构。部署步骤和角色授权详见完整包中的 docs/deployment.md 和 docs/guide。

Vibe-Skills 精简包用于阅读、复用技能。精简包不包含宿主工具、模型服务和业务接口。升级时请整体更新同版本插件。需求、方案和开发提供原生会话。系统测试通过复制依据进入项目会话，结果在工作台预览后登记。
