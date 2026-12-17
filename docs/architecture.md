# 系统架构与数据模型

[文档目录](README.md) · [管理 API](management.md) · [开发与测试](../CONTRIBUTING.md)

读代码时可以从两个问题入手。**这份报告测了哪个版本？** 沿 `records.parent` 查询。**当时计划何时完成？** 从 `record_times` 找到对应的 `time_history` 快照。当前进度则取自 `stage_times`。

## 运行结构

```mermaid
flowchart LR
    Browser["桌面浏览器"] -->|HTTPS| App
    DSH["DSH 侧栏"] --> Host["宿主路由<br/>plugin/host.mjs"]
    Host -->|"/vibe/"| App["Express<br/>server/main.ts"]
    App --> UI["静态资源<br/>web/"]
    App --> API["管理 API<br/>/vibe/api"]
    API --> DB[("PostgreSQL")]
    Host --> Repo["个人 Git 副本"]
    API --> Files["附件目录"]
    Source["HTTP / HTTPS 仓库"] -->|个人 Git 认证| Repo
```

[独立服务](../scripts/start-web.sh) 同时提供网页、API 与附件。生产部署见[部署指南](deployment.md)。开发时也可使用[联合启动脚本](../scripts/start.sh) 在独立 DSH Web profile 中链接 [plugin/](../plugin/package.json)。[插件客户端](../plugin/client.js) 注册侧栏和全屏 iframe。[宿主路由](../plugin/host.mjs) 把静态资源和 API 请求转到管理员配置的 Vibe 服务。直接访问 `/vibe/` 和从 DSH 打开共享同一个工作台。

管理服务通过 [core.ts](../server/core.ts) 建表、建立连接池并核对系统角色。服务器通过 VIBE_DATABASE_URL 连接 PostgreSQL。未配置时，本机脚本创建独立数据库与 Unix 套接字。附件保存在服务端文件系统。Git 副本保存在用户电脑，数据库保存仓库绑定和已登记提交摘要。路径见[本机配置](operations.md)。

## 从页面定位到代码

| 要改的行为 | 浏览器入口 | 服务端入口 |
| --- | --- | --- |
| 登录、导航、切换系统、请求头 | [app.js](../web/app.js) · [ui.js](../web/ui.js) | [main.ts](../server/main.ts) · [core.ts](../server/core.ts) |
| 系统档案、角色和代码库 | [settings.js](../web/settings.js) | [main.ts](../server/main.ts) · [git.ts](../server/git.ts) |
| 看板、记录详情、版本对比与提交 | [documents.js](../web/documents.js) · [forms.js](../web/forms.js) | [records.ts](../server/records.ts) |
| 编辑器、模板与旧文档 | [index.js](../editor/index.js) · [templates.js](../editor/templates.js) · [legacy.js](../editor/legacy.js) | [document.ts](../server/document.ts) · [blocknote.ts](../server/blocknote.ts) · [legacy-schema.ts](../server/legacy-schema.ts) |
| 截图粘贴、临时上传与文件引用 | [uploads.js](../editor/uploads.js) | [attachments.ts](../server/attachments.ts) |
| 排期、阶段时间轴与改期历史 | [schedule.js](../web/schedule.js) · [timeline.js](../web/timeline.js) · [time-fields.js](../web/time-fields.js) | [schedule.ts](../server/schedule.ts) |
| 阶段状态、按期率与甘特图 | [calendar.js](../web/calendar.js) · [gantt-scale.js](../web/gantt-scale.js) · [gantt.js](../web/gantt.js) | 复用 [schedule 快照](management.md#阶段时间管理) |

## 一次提交如何落库

```mermaid
sequenceDiagram
    participant UI as 工作台
    participant API as 管理服务
    participant DB as PostgreSQL
    opt 插入图片或附件
        UI->>API: 上传文件流
        API->>DB: 登记临时附件
        API-->>UI: 返回文件 ID 和相对地址
    end
    UI->>API: 提交记录及可选时间变更
    API->>API: 校验会话、字段与文档结构
    API->>DB: 开启事务，锁定系统并核对角色
    API->>DB: 检查编号、上游记录和当前版本
    alt 校验通过
        API->>DB: 追加成果，关联附件及排期快照
        DB-->>API: 提交事务
        API-->>UI: 返回 id、num、version
    else 版本过期或引用无效
        API->>DB: 回滚事务
        API-->>UI: 返回错误和原因
    end
```

1. [record()](../server/records.ts) 在事务中核对系统和角色。新需求从 `systems.counter` 取得系统内下一个序号。普通成员修订需求还要核对当前维护人。
2. 下游提交必须引用同一系统、同号需求的指定上游记录。[DSH 插件](../plugin/local-git.mjs) 在用户电脑上查询绑定分支的提交。浏览器接受手填 SHA。服务端校验 SHA 格式和绑定标识，在事务中写入分支和提交摘要，不访问 Git。
3. 服务用 `base` 对比本阶段最新版本号。写入过期时返回 `409`。成功后追加记录，再调用 [publishFiles()](../server/attachments.ts) 和 [linkTime()](../server/schedule.ts)。中途失败会回滚编号、成果、首次附件引用和时间变更。
4. 上传文件流早于成果事务。若提交失败，未被引用的文件仍按临时文件规则处理。系统不会回滚已经完成的文件上传或在原仓库执行发布。

## 数据表与关键约束

结构由 [SQL 迁移目录](../server/migrations) 按顺序定义。启动时取得迁移锁并验证校验值，详见[迁移和回退](migrations.md)。

| 表 | 关键字段 | 作用 |
| --- | --- | --- |
| `users` | `id, username, root, enabled` | 全局账号与平台管理权限 |
| `sessions` | `token, uid, expires` | 保存会话令牌的摘要和过期时间 |
| `systems` | `id, code, counter, repo, analysis_dirs` | 系统标识、需求序号计数器和当前主仓库绑定，repo.additional 保存其余绑定 |
| `schema_migrations` | `name,checksum,applied` | 升级记录 |
| `requirements` | `sid,num,proposer,maintainer` | 原提出人和可移交的维护人 |
| `submission_receipts` | `sid,uid,request_id,fingerprint,record_id` | 同一用户操作的提交回执 |
| `system_changes` | `sid,revision` | 业务变更后用于页面重新获得焦点时核对数据 |
| `git_bindings`、`git_tasks` | `id,sid` | 仓库绑定历史与旧版服务端 Git 任务历史 |
| `management_audit` | `actor,sid,action,detail` | 成员、权限、交接及仓库管理事件 |
| `record_attachments` | `sid,record,attachment` | 每个正式版本的附件引用 |
| `members` | `sid, uid, roles` | 按系统叠加角色。超级管理员依据 `users.root` 自动获得全部角色，不依赖成员记录 |
| `records` | `sid, num, kind, version, parent` | 同系统、同号、同阶段版本唯一。复合外键限制上游归属 |
| `requirement_evidence` | `record, evidence` | 按正式版本关联需求分析所用基线与证据摘要 |
| `attachments` | `id, sid, uid, kind, first_record` | 文件元数据及首次正式引用，UUID 对应磁盘文件 |
| `stage_times` | `id, sid, num, kind, round, revision` | 当前轮次的日期和负责人。初始化及未绑定调研的 `num` 为空 |
| `time_history` | `slot, revision, snapshot` | 同一时间记录每次修订的快照、原因和操作人 |
| `record_times` | `record, slot, revision` | 一条成果至多绑定一份提交时的快照 |

### 三种变化分别存在哪里

| 用户操作 | 数据变化 | 保持不变的部分 |
| --- | --- | --- |
| 需求从 V2 改到 V3 | `records` 追加同号 `req`，`version` 增加 | 旧方案的 `parent` 继续指向 V2 |
| 本轮计划延后一天 | `stage_times.revision` 递增，`time_history` 追加快照 | 首次计划、成果版本和提交时快照 |
| 已完成测试后安排复测 | 新建 `stage_times` 行，`round` 增加 | 上轮测试报告和实际完成日 |

## 读路径与性能边界

[app.js](../web/app.js) 刷新时先获取账号和系统列表，再读取当前系统数据。成果页只读取压缩后的系统摘要，列表每页显示 50 条，按需取版本目录、正文和时间快照。详见[读取策略与容量边界](queries.md)。

排期和甘特图只需 `GET systems/{sid}/schedule`。服务在同一可重复读事务中读取阶段时间、成员和精简成果。前端按返回的业务日期计算状态，按轮次绘制条目。切换尺度、收起、查看偏差均在浏览器内完成。单条阶段的完整修订日志由排期详情按需查询。

图表的日期裁剪与刻度逻辑可用 [gantt.mjs](../tests/gantt.mjs) 单独验证。跨系统隔离、旧报告依据和历史快照需要结合[集成测试](../CONTRIBUTING.md)核对。


## 可选需求分析通道（管理版默认关闭）

需求分析 Skill V0.4 使用桌面 DSH 插件的私有套接字 `~/.dsh/profiles/desktop/.vibe/req.sock` 调用官方 DeepSeek V4 Flash。模型通过 DSH 的工具调用提出检索词或文件和起始行。管理服务每轮检查登录、需求权限、版本、授权范围和绑定基线，验证工具参数后从固定提交取回筛选后的片段。模型可以据此继续检索。成稿阶段只接收工作台上下文和可追溯的业务摘要。基于代码证据的新建建议另做一致性核对，有问题时最多重写两次，每次重写后复核。用户看到业务摘要及待采用内容。采用操作只更新 BlockNote，正式记录写入和历史版本仍走原有事务。详见[需求分析](guide/requirement-analysis.md)。

## 系统图谱的生产和消费

系统管理员指定一名本机 Git 能读取绑定仓库的知识库管理员。管理员登录 DSH 后，本机插件按系统领取任务，使用隔离 Git 副本与 UA 进行分析。原始结构图、领域图和增量基线保存在本机。服务端接收过滤过的业务节点、关系和提交标识，验证后在 PostgreSQL 同一事务内写入 JSONB 快照并切换生效版本。保留最近三个成功版本，数据库备份覆盖这些快照。

需求会话通过管理员已发布的图谱调查系统。服务端按系统与内容摘要缓存检索索引，最多保留八份。使用中文分词、业务别名、加权关键词与相邻关系检索，无需 Git、模型或向量数据库。业务人员的 DSH 在本机组织调查，调用其获准使用的模型。正式成果记录图谱版本及查询命中的业务节点，不包含技术定位信息。WeKnora 制度库的既有授权与引用流程独立。接口详见[管理 API](management.md#系统知识图谱与需求分析)。
