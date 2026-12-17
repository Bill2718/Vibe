# 管理 API 与版本约定

[文档目录](README.md) · [架构与数据模型](architecture.md) · [请求封装](../web/ui.js) · [路由入口](../server/main.ts)

## 请求约定

浏览器和 DSH 入口共用 `/vibe/api` 前缀。下表以 `{sid}` 表示系统的数值 ID，可从 `GET me` 返回的 `systems` 取得。请求中的系统编号、角色、记录归属由服务端重新验证。

- `GET health` 和 `POST login` 无需会话。其余接口使用登录返回的 HttpOnly Cookie，服务端会话有效期为 12 小时。
- 写操作使用同源 POST，发送 `X-Vibe: 1`。浏览器同时携带 `X-Vibe-User`，值为当前账号 ID，用于发现其他标签页切换登录的情况。
- 除二进制上传外，POST 使用 `application/json`，无参数时发送 `{}`。除图谱上传外，JSON 请求体限制 512 KiB。原始文件流见[图片与附件](#图片与附件)。
- 服务端统一校验身份与系统权限。可参考[本地测试客户端](../scripts/local-client.mjs)和[示例初始化](../scripts/example.mjs)。请勿在共享脚本中保存登录信息。

## 接口

| 方法 | 相对路径 | 请求与行为 |
| --- | --- | --- |
| GET | `health` | 检查数据库连接，成功返回 `{"ok":true}` |
| POST | `login` | `username`、`password`，成功后设置会话 |
| POST | `logout` | 注销当前会话 |
| POST | `password` | `current`、`next`，验证原密码，修改后使其他会话失效 |
| GET | `me` | 返回 `user`、`localGit` 与有权访问的 `systems`。每个系统包含有效角色、主仓库 `repo` 和主仓库排在首位的 `repos` 数组。对象为 `{source,branch,bindingId,updated,name?}`，未绑定时返回 `null` 和 `[]` |
| GET / POST | `users` | 超级管理员读取账号列表，或提交 `username`、`name`、`password` 创建账号 |
| POST | `users/{id}` | `name`、`enabled` 和可选的新 `password`。停用或重置密码会清除该账号的会话 |
| POST | `systems` | `code`、`name`、`description` 和可选的 `timing`。返回 `id`。编码唯一且创建后不可修改 |
| GET | `systems/{sid}/settings` | 系统管理员读取主仓库 `repo`、全部绑定 `repos` 和可配置的成员 |
| POST | `systems/{sid}/manage/{action}` | 见下表，需要该系统的管理角色 |
| GET / POST | `systems/{sid}/records` | 读取全部正式历史，或按角色追加[成果记录](#记录) |
| POST | `systems/{sid}/uploads/{kind}?name=` | 文件名用 URL 编码。上传原始文件流，返回 `id`、`name`、`type` 和 `url` |
| GET | `systems/{sid}/files/{id}` | 读取图片或下载附件，可加 `?download=1` 强制下载 |
| POST | `systems/{sid}/discard` | `ids` 数组，清理本人在该系统上传且未被正式记录引用的文件 |

### 系统管理动作

| `action` | 请求体字段 | 行为 |
| --- | --- | --- |
| `profile` | `name`、`description` | 修改系统档案 |
| `enabled` | `enabled` | 启停系统 |
| `member` | `uid`、`roles` | 保存完整角色集合，空数组表示移除 |
| `bind` | `source`、`branch` | 兼容旧请求，保存 HTTP 或 HTTPS 主仓库，保留其他绑定，返回绑定对象 |

`users.root` 标识超级管理员，初始账号为 `admin`。服务端为其返回全部系统及五项有效角色，包括未显式分配成员的系统。`settings.users[].root` 标识该成员的角色是否固定。对超级管理员调用 `manage/member` 返回 403。超级管理员可修订其他维护人的需求和代填实际时间，保留原归属、提交者及修订记录。

账号停用使既有会话失效。管理员必须保留自己的系统管理角色。角色 admin、req、design、dev、test 在系统内叠加。系统停用后管理员仍可启用，业务访问暂停。仅有需求角色的成员可阅读正式内容，开发记录会省略 content.git。系统管理员、设计、开发或测试人员可读已登记的提交详情。系统摘要提供仓库配置和绑定标识。

### 多仓库管理

`POST systems/{sid}/manage/bind` 支持以下 operation。仅系统管理员可操作已启用系统，返回所操作的绑定对象。

| operation | 其他字段 | 行为 |
| --- | --- | --- |
| add | source、branch、可选 name | 添加仓库。首个为主仓库，重复地址和分支返回 409 |
| replace | bindingId、source、branch、可选 name | 编辑指定绑定。仅改名保留原 ID，更换地址或分支生成新 ID |
| primary | bindingId | 将指定绑定设为主仓库 |
| remove | bindingId | 移除绑定，保留历史。存在其他绑定时须先切换主仓库 |

Git 读写由各仓库校验本机 Git 身份。仅下载建库模式在增删或换绑时重置联合图谱，技术阶段授权按 bindingId 隔离。普通开发登记可选任一有效绑定，每条记录对应一个提交。AI 会话联合分析所有已授权仓库，编码目标为首个获开发授权的绑定。

管理设置的 repositoryScopes 以绑定 ID 为键，含 directories、design 和 development。两种技术会话的范围接口返回 repositories 数组，每项含 bindingId 和该阶段的 directories，空数组表示未授权。多仓库代码证据的 commits 按授权仓库顺序给出 bindingId 和 sha。每条引用含 bindingId、仓内相对路径 path 和行号 from、to。服务按仓逐项复核授权，拒绝遗漏基线、跨仓借用目录和失效会话。

### DSH 个人仓库操作

`localGit` 表示当前入口可使用 DSH 本地操作。DSH 宿主处理 `POST systems/{sid}/local/{action}`，根据当前会话读取服务端角色和仓库配置。请求体包含 `bindingId`，用于确认所选的绑定仍有效。

| `action` | 权限与响应 |
| --- | --- |
| `status`、`download`、`sync` | 系统成员使用，返回 `{path,sha,branch,updated,dirty}` ，无副本时 `status` 返回 `{}` |
| `commits` | 开发人员使用，可选 `q` 搜索，返回 `[{sha,date,message}]` |

Git 在当前用户的电脑上运行，远端认证使用个人 Git 凭据。仓库目录、工作区状态和可选提交列表由 DSH 直接返回给当前客户端。

## 阶段时间管理

| 方法和相对路径 | 约定 |
|---|---|
| GET `systems/{sid}/schedule` | 一致性读取业务日期 today、排期 times、可指派成员 members、精简成果 records。成果摘要含版本、提交人、上游 ID、关联轮次 ID 和时间修订号，不含正文、附件数据或 Git 内容 |
| POST `systems/{sid}/schedule` | 创建、更新、撤销、更正时间和新增轮次。kind 支持 init、req、design、dev、test。正式需求使用 num。调研省略 num 并在创建时传 title。初始化不传 num |
| GET `systems/{sid}/schedule/history?id={slot}` | 返回该系统内该轮所有修订快照，按修订号倒序，含操作人、时间、动作和原因 |

日期字段 ps、pe、started、finished 分别表示计划开始、计划完成、实际开始、实际完成。传 YYYY-MM-DD，省略表示不改，null 表示清空允许清空的日期。计划成对设置，初次计划存为 `initial_start`、initial_end、planned_on。实际日期不能晚于上海时区今天。负责人 owner 是本系统具有对应角色的用户 ID，需求由当前维护人负责，默认是原提出人。除超级管理员外，已指定负责人时，实际日期由具有对应角色的负责人维护。系统管理员可协调计划并负责初始化。

首次写入传 base 为 0。后续发送 id 和当前 revision 作为 base。action 默认为 save，可取 next、correct、cancel。新增轮次需上一轮已完成，传上一轮 id、revision 和新日期。仅当前轮可编辑。撤销限未开始、无实际日期、未关联成果的工作。调整计划、更改已记录的实际日期、更正和撤销须传 reason。版本冲突返回 409。原计划与旧快照不可覆盖。

新建系统和提交成果的请求可额外传 `timing` 对象，包含时间修订号 base、时间字段，可选 id、owner、reason。阶段、所属系统和需求编号由外层提交确定。首次需求引用既有调研时，传该调研的 id、base。时间、编号、成果、附件引用在同一事务中落库。省略 timing 仍可提交，若有对应排期自动关联当前修订。读取正式记录时 timing 为提交时的快照，未关联则为 null。

`stage_times` 保存每一轮和首次计划，time_history 追加修订快照，record_times 关联成果和快照。初始化按系统管理，调研可先于需求。升级时自动建表和索引，无回填。页面按需查询历史，排期与甘特图视图无需下载所有文档。成果视图仍使用完整记录列表。

「需求管理 → 甘特图」仅读取本系统的 schedule 快照。按正式需求编号关联四个阶段，排除已撤销轮次和未绑定编号的调研。初始化单列。当前轮取每个阶段最近的有效轮次，偏差相对该轮当前计划计算，首次计划单独展示。业务日期使用响应中的 today。筛选、缩放、折叠、查看历史轮次和明细均在本地完成，不调用排期写入接口。

## 图片与附件

- 需求、方案、开发设计和测试分别校验 req、design、dev、test 角色。开发设计使用 `POST systems/{sid}/uploads/devDesign?name=文件名`。单文件上限 100 MB（104,857,600 字节），超限返回 413，空文件返回 400。文档 JSON 中的 image 和 file 块只保存文件名、同源相对 URL、说明等属性，文件流独立于 512 KB 正文请求。
- 服务按实际字节计数，使用随机 UUID 写入当前实例的 VIBE_HOME/attachments。文件名不参与构造存储路径。PostgreSQL 的 attachments 记录所属系统、角色阶段、上传者、原文件名、大小、类型与首次引用记录。备份和恢复须同步处理数据库和附件目录。
- 新文件在首次提交前仅上传者可读，提交时校验系统、阶段、作者、有效期和文件类型，记录和首次引用在同一事务内生效。提交后按系统成员权限读取，后续版本可以复用同系统已公开给成员的文件。修改时移除附件不影响历史版本。每次请求均核验当前账号及成员资格。
- 退出编辑会清理本次尚未引用的文件，遗留的临时文件 24 小时后不可访问，服务启动和每小时清理过期记录。服务启动还会清理超过一天、没有数据库记录的残留文件。
- 仅按文件头识别 PNG、JPEG、GIF、WebP 用于内联显示，其他类型一律按二进制附件下载。下载使用原文件名。当前未接入恶意文件扫描或外部存储服务。

## 记录

浏览器向 `POST systems/{sid}/records` 传递 `requestId`（UUID），同一编辑窗口重试使用同一标识。服务端以系统、用户和请求号为键，按规范化请求内容计算摘要，同一请求返回原编号与版本，不一致时返回 409。旧客户端仍可省略该字段，省略时不提供新建去重保证。回执与版本一同提交。

`GET systems/{sid}/receipts/{requestId}` 在当前账号权限范围内返回 `{record:{id,num,version}}`，未查到已提交操作时返回 `{record:null}`。用原请求号重试可以处理第一次提交尚在执行的情形。[移交接口](migrations.md)只允许系统管理员调用。

每条正式记录由系统、需求序号、类型和版本号唯一确定。输入包括 kind、num、base、parent 和 content。新建需求省略 num，base 为 0。其他阶段的 parent 精确指向同系统同号上游行。方案编号沿用需求号，在同一需求下只有一组方案修订。开发设计按需求独立升版，开发记录和测试的版本号表示登记次数。开发设计和开发记录共用 dev 权限与排期，分别保留提交时的时间快照。

| kind | 对应上游 | content 的主要字段 |
|---|---|---|
| req | 无 | title、doc |
| design | 需求版本 | doc |
| devDesign | 方案版本 | doc，独立版本号，首版 base 为 0 |
| dev | 开发设计版本，尚无开发设计时直接关联方案版本 | changes、self、notes、sha、bindingId 以及可选的 message（最长 500 字）。sha 需为完整的 40 或 64 位十六进制值。写入前校验 SHA 格式、权限和当前绑定，保存所登记的提交摘要 |
| test | 开发记录 | doc、result。手动选择通过、未通过或未完成 |

新文档的 `doc` 结构为 `{"type":"blocknote","version":1,"blocks":[...]}`。blocks 保存 BlockNote 原生块，包含富文本样式、嵌套、表格行列和列宽。server/blocknote.ts 校验块类型、标识唯一性、样式、HTTP(S) 链接和表格结构。单表最多 500 行、40 列，合并的单元格不能重叠或越界。文档提交沿用 512 KB 请求体上限。正文至少包含有效文字、表格数据或已上传的图片或附件。测试表格的列可修改，表格中填写的结论不自动推算 result。

旧版 `type: "doc"` 文档仍由 `server/legacy-schema.ts` 和 `server/document.ts` 校验。未含 doc 的既有请求仍兼容旧结构。需求可传 title、background、goal、detail、sections、cases、notes，方案可传 business、technical、ui、tasks、verify，测试可传 environment、cases、issues、result。旧数据读取时按原字段转成文档视图，不批量回写。修改时生成新版本。

服务按系统加事务锁，再检查本类型最新版本与 base 一致后写入，防止两人同时创建两份方案或覆盖同一修订。上游产生新版不会阻止使用历史版本。既有记录不可原地修改。看板从正式记录计算各列，无需求流程状态字段。列表使用[摘要及按需正文接口](queries.md)，原 records 全量读取接口保留兼容。

## 请求示例

以下是独立示例。写入会创建正式数据，请在隔离实例验证。`id` 是全局记录主键，`num` 是系统内需求序号，`parent` 取具体上游记录的 `id`。`base` 是正在编辑的本阶段最新版本号，不能传上游版本号。

### 新建一条需求

`POST systems/{sid}/records`，当前账号需有 `req` 角色。

```json
{
  "kind": "req",
  "base": 0,
  "content": {
    "title": "导出班组维修记录",
    "doc": {
      "type": "blocknote",
      "version": 1,
      "blocks": [
        {
          "type": "paragraph",
          "content": [{ "type": "text", "text": "导出当前筛选范围内的维修记录。", "styles": {} }]
        }
      ]
    }
  }
}
```

成功返回 `id`、`num`、`version`。例如 `{"id":41,"num":7,"version":1}`。假设这条记录是需求 7 的首版，下一次修订需求使用 `num: 7` 和 `base: 1`。为它首次提交方案则使用 `kind: "design"`、`num: 7`、`base: 0`、`parent: 41` 和方案正文。

### 给方案排期

`POST systems/{sid}/schedule`，以系统内已存在的需求 7 为例。授权人员可在方案正文提交前设置日期。

```json
{
  "kind": "design",
  "num": 7,
  "base": 0,
  "ps": "2027-01-04",
  "pe": "2027-01-08"
}
```

响应是当前轮次快照。假设返回 `id: 12`、`revision: 1`，随后调整同一轮的结束日期，仍向同一路径提交。

```json
{
  "kind": "design",
  "num": 7,
  "id": 12,
  "base": 1,
  "pe": "2027-01-09",
  "reason": "增加一次班组评审"
}
```

这里的 `base` 取排期的 `revision`。读取 `GET systems/{sid}/schedule/history?id=12` 可查两次修订。首次计划完成日仍为 1 月 8 日。

## 错误处理

错误响应使用 JSON 字段 `error`。写入失败时先保留当前输入，再按原因处理。

| HTTP | 处理 |
| --- | --- |
| 400 | 校验字段、日期顺序、调整原因、正文结构和附件引用 |
| 401 | 核对登录信息或重新登录 |
| 403 | 核对来源、系统状态、成员角色和负责人 |
| 404 | 核对资源标识，检查临时附件是否过期 |
| 409 | 读取错误信息。若账号、成果版本或排期修订已变化，刷新后核对。若本地副本状态变化，先检查仓库 |
| 413 | 检查 JSON 请求体或单文件大小 |
| 422 | 按提示检查仓库来源、分支、网络或凭据 |
| 429 | 登录失败次数过多，稍后重试 |
| 500 | 查看对应实例的管理服务日志 |

## 系统知识图谱与需求分析

[管理员建库](graph-worker.md) · [需求分析](guide/requirement-analysis.md)。下表路径相对 `/vibe/api/systems/{sid}`。所有写操作为 POST。GET me 的每个系统增加 graphOwner、graphRunner 及 graphVersion。未绑定时 repo 为 null，未发布或停用时 graphVersion 为 null。

| 路径 | 权限和行为 |
|---|---|
| GET graph、graph/jobs、graph/jobs/{id} | 系统成员读取状态、最近 50 个任务或单次任务，不返回原始图谱和工作目录 |
| graph、graph/owner | 系统管理员提交 ownerId 创建或移交。无需绑定 Git。下载模式移交后在有可用版时自动安排重建，本地模式移交后新管理员须重新配置目录 |
| graph/enabled、graph/aliases | 系统管理员提交 enabled 启停，或提交 term、aliases 配置同义词 |
| GET 和 POST local/graph-environment | 仅 DSH 桌面，管理员检查本机环境，确认时提交 bindingId 并探测模型 |
| POST local/graph-directory | 仅桌面指定管理员，action 为 read、check 或 save。check 和 save 提交 directory 绝对路径。save 带 modeRevision，保存后立即同步。路径仅在插件处理 |
| graph/mode | 知识库管理员提交 mode（local 或 repository）和当前 modeRevision。本地绑定传随机 UUID binding。任务未结束时禁止切换。GET graph 返回 mode、modeRevision、directoryBound 和已发布版本来源 versionMode |
| graph/runner | 当前知识库管理员提交 bindingId，多仓库还需按顺序提交全部 bindingIds，启用本系统内置执行器。移交或换绑失效 |
| graph/update | 发布后，任一系统成员可手动发起更新。本地模式仅在保存并检查更新或点击检查更新时执行，结果显示两份图谱中的变更文件数。重复触发返回现有任务，下载模式运行中合并为一次后续检查，本地同步合并到当前任务 |
| graph/initialize、graph/rebuild、graph/cancel、graph/rollback | 知识库管理员操作。回滚需提交 version |
| graph/search、graph/workflow、graph/rules、graph/related | 需求人员提交 version、base、可选 num 和 query。查询使用业务词，展开使用节点编号。响应包含 hits、warnings、version、ticket |
| records | 原生需求会话随草稿提交 graph 对象，包含 version 和本轮 tickets。凭据有效期一小时，至少含一次 search。事务内复查登录、角色、维护人、需求基线和生效图谱版本。手工需求可省略 graph |
| manage/analysis | 传 bindingId 选择仓库，省略时兼容主仓库。管理员配置该仓库的技术阶段目录，使用 design 和 development 分别开通用途。非空 directories 最多 24 项且须提交 deepseek=true。需求会话不读取此范围 |

本地模式使用 me 中仅向管理员返回的 graphDirectoryBinding 匹配本机目录，领取和执行时携带 binding。上传时提交业务图谱、两图一致的 sha 及内容摘要 digest，无需 Git 绑定清单。详见[同步说明](guide/local-graph-sync.md)。

管理员插件沿用登录会话向 `/vibe/api/graph-agent/heartbeat` 与 `claim` 提交 sid。claim 返回 job 或 null。任务中的 lease 是一次性任务租约。同一账号多端登录只有一个进程能领取同一任务。无需注册设备。续租、候选上传、完成、失败分别向 `graph-agent/jobs/{id}/progress`、`upload`、`complete`、`fail` 提交 sid 和 lease，附带相应 stage、graph 与 sha、unchanged 或 reason。图谱上传 JSON 上限 12 MiB，其余 JSON 请求沿用 512 KiB。失去授权或租约失效时不能继续发布。

旧需求表单 analysis、analysis/verify 停止提供模型服务，开启分析功能时返回 410。历史需求文件保留，旧采用凭据无法写入新版本。

## DSH 方案会话

[桌面使用说明](guide/design-session.md)。插件本机 POST /vibe/api/design-session 使用 sid、num、parent、record 创建绑定，首次创建的 record 为 null。共享服务提供 GET systems/{sid}/design-session 返回当前绑定、目录与授权范围摘要，GET systems/{sid}/design-session/mine 返回本人最近 100 条方案版本及对应需求标题和版本。两者校验 design 权限。

提交沿用 records，kind 为 design，附 requestId、num、parent、base、content 和 designSession。后者含 scope、可选 sha 及 references 数组，每项为 path、from、to。事务中重新核对绑定与授权，校验范围及版本。证据来源标记 client-reported，reviewed 为 false。服务不接收个人副本，也无法独立验证该提交在本机的内容。原表单的 designAnalysis 与 designSession 互斥。

## DSH 开发会话

[桌面操作](guide/development-session.md)。插件本机 POST /vibe/api/development-session 用 sid、num、parent（所选方案）、record（最新开发设计或 null）和 coding 绑定一次桌面任务。GET systems/{sid}/development-session 返回授权目录和仓库范围摘要。GET systems/{sid}/development-session/mine 仅返回本人最近一百条开发设计和开发记录。两项均检查 dev 权限。

管理接口 manage/analysis 在非空目录下用 development=true 单独启用开发。开发设计与开发记录沿用 records 和 requestId，增加 developmentSession 对象，包含 scope 与基线 sha。客户端核对实际 Git，服务在事务内重新检查仓库与授权摘要。开发记录要求关联当前开发设计，且两者基线相同。content.git.sha 指向本次本地提交。服务端只保存客户端登记信息，不能证明远端已经收到提交。未带 developmentSession 的手工流程维持原契约。

## 系统知识库

下列接口相对 `/vibe/api/systems/{sid}/`。所有 POST 传当前整数 revision，首次为 0。成员可读状态和验证当前有效连接，管理动作限系统管理员。系统须启用。

| 方法与路径 | 行为 |
| --- | --- |
| GET knowledge | 返回 state、revision 和可用状态。仅管理员可见预置 options。空数组表示未授权连接，null 表示配置错误 |
| POST knowledge/check | 固定词验证当前绑定，返回 name、hits、verified，不返回片段和凭据 |
| POST manage/knowledge-verify | 另传 source，返回验证结果、tenant、kb、preview。不会改变绑定 |
| POST manage/knowledge-bind | 另传 source 和前一步的 preview。复验目标，成功后新增 active 版本 |
| POST manage/knowledge-disable | 将 active 变为 disabled，恢复需重新预览并绑定 |
| POST manage/knowledge-unbind | 将 active 或 disabled 变为 unbound |

管理变更按系统串行，版本和审计在同一事务追加。403 表示无权访问，409 表示状态、目标或版本已变化，502 表示远端拒绝、连接失败或协议不符，503 表示连接文件异常，504 表示验证超时。详见[操作说明](guide/administration.md#配置-weknora-知识库)。运行 `npm run test:knowledge` 使用隔离 PostgreSQL 和本地模拟服务检查管理契约。

## 需求知识核对

GET me 中 systems 的 knowledgeRevision 非空时，需求和方案提交须提供知识参考，其他成果类型不变。下列路径相对 `/vibe/api/systems/{sid}/`。

| 接口 | 契约 |
| --- | --- |
| POST knowledge/search | 需求角色传 revision、requestId、base、可选 num、2–64 字业务 query 及 model 布尔值。返回 ticket、status（found、empty 或 failed）、hits。每条含 ref、title、position、excerpt。模型模式失败直接报错 |
| POST records | 复用同一 requestId。knowledge 含 ticket 及 decisions 数组。每项含 ref、target、note，逐一覆盖命中编号。target 为需求背景、需求目标、详细需求、验收标准、不适用或冲突已处理。无命中或人工故障例外传空数组并提供 reason。意见及原因各限 300 字 |
| GET board/records/{record} | 返回当前版本的 knowledge 摘要，含状态、绑定版本、处理意见和例外原因。不含远端片段及凭据 |
| GET records/{record}/knowledge/{ref} | 重新校验成员、绑定版本、文档与片段，成功返回 title、excerpt、changed。无权访问或来源失效时拒绝返回 |

凭证绑定系统、用户、需求编号、基线版本、操作号及知识库配置版本。检索结果变化时返回 409。服务端在事务外复验来源，事务内检查成员、绑定和版本并写入成果及引用。相同操作号的成功重放优先返回原回执。知识库不替代用户对正文和引用适用性的确认。

## 方案知识核对

启用知识库时，POST knowledge/search 增加 stage=design、num、parent（所选需求记录 ID），base 为当前方案版本。要求设计角色，无需需求维护权。prior 返回该需求版本的历史处理意见及其与当前命中的对应关系。只有绑定版本、文档 ID、片段 ID 和内容摘要一致才标为已复核。不能按 K 编号直接继承。

POST design-analysis 传 knowledge.ticket 和 knowledge.requestId。原生方案会话可在草稿前 POST knowledge/verify，传 ticket、requestId、num、parent、base。提交沿用 records.knowledge，target 限业务设计、技术设计、界面说明、实施任务、测试建议、不适用、冲突已处理。已有需求凭证不能用于方案，切换上游版本需重新检索。绑定有效时“不查 Git”不会免除知识核对。只有用户明确提交后才写入方案、知识依据与 Git 引用。详情复用 board/records/{record} 和 records/{record}/knowledge/{ref}。Git 依据继续使用管理员可见的 design-analysis/evidence/{record}。

## 开发设计知识核对

开发角色通过 POST knowledge/search 传 stage=devDesign、num、parent（所选方案记录 ID）、base（同号开发设计当前版本）及通用检索字段。服务端沿方案的 parent 取同系统同号需求。prior 对应方案，requirementPrior 对应需求，各自独立比对本轮命中。无历史引用时省略相应字段。

原生会话用 model=true 检索。每次生成、评审、修订、整理知识参考前调用 POST knowledge/verify，显式传 stage=devDesign，其余字段同方案。正式提交沿用 records.knowledge，target 为手工模板章节、原生七节标题、不适用或冲突已处理。绑定启用时，提交开发设计必须完成核对。服务端按 dev 权限复验版本、来源、凭证与处理意见。原生 developmentSession 可附 references 数组，每项记录授权目录内的 path、from、to，和 SHA 一起由客户端报告。开发记录与测试记录不接受开发设计检索凭证。

## 编码与自测知识核对

开发角色调用 POST knowledge/search，stage=dev，num 为需求号，base 为已有开发记录次数，parent 为所选开发设计记录 ID。无开发设计时选择方案。sha 为小写 40 或 64 位完整提交号。手工登记取 content.sha，原生会话取 developmentSession.sha（已确认的基线），完成后另以 content.sha 登记实际提交。服务器验证绑定与声明的一致性，Git 对象和测试结果由客户端核对。

requirementPrior、prior、developmentPrior 分别对应实际需求、方案和开发设计，缺失的历史依据不补造。POST knowledge/verify 复用 stage、sha、num、base、parent、requestId 和 ticket。原生登记只接受允许模型使用的凭证。提交 records 的 knowledge.decisions 逐项关联变更说明、自测情况、测试注意事项、不适用或冲突已处理。已启用时不可省略知识核对；相同操作号和内容重试复用已有回执。

## 系统测试和复测知识核对

测试角色使用 POST knowledge/search，stage=test，parent 为同号开发记录 ID，sha 必须与该记录的完整提交一致，base 为已登记的测试次数。沿实际父链返回 requirementPrior、prior、developmentPrior、codingPrior。手动检索默认 model=false，助手复制和回填使用 model=true 的检索凭证，POST knowledge/verify 复验同一任务。round 是浏览器为本次回填生成的标识，不包含服务端 ticket。

启用绑定时，首次测试和复测提交 records 都必须携带 knowledge。decisions 的 target 为测试环境、测试项、问题与备注、不适用或冲突已处理。仅测试项要求非空 cases 字符串数组，编号由 TC- 和 1 至 6 位数字组成，须唯一对应五列表格首列或旧版 cases.scene 开头。服务端从父记录复验 SHA，复查来源后将报告和知识处理意见一同保存。报告详情返回引用编号、处理意见、测试项编号和历史复核状态，来源另行鉴权。报告结论仍由测试人员选择。


## 交付与测试

开发记录的交付接口为 `systems/{sid}/delivery/{record}`。GET 返回 pending、pushed、verified 或 rebound。仓库地址、交付分支和提交仅返回给开发或测试人员。POST 由插件在实际操作后传入 action（push 或 verify）及完整 sha。服务按登录、系统角色、仓库绑定和记录核对后登记，真实远端检查由插件执行。

DSH 本机使用 POST `systems/{sid}/local/delivery/{record}/push`（confirm 为 true）和 `verify`。测试会话使用 POST `testing-session` 和 `testing-session/report`。读取报告须携带相同用户、系统、开发记录和会话编号。最终报告通过原成果提交接口登记。详见[交付操作](guide/code-delivery.md)和[报告核对](guide/testing.md)。
