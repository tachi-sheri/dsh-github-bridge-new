# dsh-github-bridge-new

DeepSeek Harness（DSH）插件：让智能体直接读写 GitHub —— 仓库、issue、Pull Request、文件内容、搜索，以及任意 REST 调用。登录复用你已经开着的浏览器会话，不用手输密码。

> 这是 [`gaolei-mark43/dsh-github-bridge`](https://github.com/gaolei-mark43/dsh-github-bridge)（npm 上的 `dsh-github-bridge`）的适配分支（fork），为 **DSH 0.2.2** 重写，并新增了浏览器登录路径。上游来源与改动见 [来源](#来源与许可)。

## 特性

- **13 个 `github_*` 工具**：仓库、issue、PR、文件、搜索，加裸 REST 调用
- **浏览器登录**：在已登录的 Edge 里打开预填好 scope 的 token 页面，从剪贴板取回令牌并校验入库，令牌不进对话记录
- **OAuth 设备码登录**：配置 `clientId` 后可用，适合无桌面环境
- **令牌托管在 DSH 凭据服务**：配置里只有凭据引用名（默认 `GITHUB_TOKEN`），不写明文
- **GitHub Enterprise Server**：改 `baseUrl` / `oauthBaseUrl` 即可

## 安装

从本地目录安装（DSH 桌面版：**设置 → 插件 → 添加插件**，选择仓库目录），或在会话里让智能体执行：

```text
plugin_manager install_bundle  target: <本仓库的绝对路径>
```

插件声明了 `dsh.bundle.patch`，安装后 profile 会多出一行 `github-bridge-new`。首次安装不需要重启；替换已装包的代码需要重启 DSH 才会加载新的模块。

## 登录

### 浏览器登录（默认）

1. 调用 `github_login`，插件用 `browser` 配置指定的浏览器（默认 Edge）打开 `https://github.com/settings/tokens/new`，scope 已预选；
2. 页面上点 **Generate token**，再点令牌旁的复制图标；
3. 调用 `github_login` 并带 `capture: true`：插件读剪贴板、用 `GET /user` 校验、然后写入 DSH 凭据库。

`github_auth_status` 查看当前登录身份与 scope，`github_logout` 清除令牌。

### 设备码登录

在配置里填 `clientId`（一个勾选了 "Device Flow" 的 GitHub OAuth App），然后 `github_login` 带 `method: "device"`，按对话里给出的验证地址和一次性代码授权。

### 为什么不直接读浏览器 Cookie

GitHub 的网页登录态不是 API 令牌：`api.github.com` 只认 token；而 Edge 127+ 的 Cookie 库使用 App-Bound Encryption，其它进程读不到，读到了也只是网页态。上面的路径能达到同样效果，且不碰浏览器凭据存储。

## 工具参考

本节写给**在 DSH 里调用这些工具、替用户完成 GitHub 操作的智能体**。人类读者只需要前面的安装与登录部分。

### 调用约定

- 每个工具接受一个 JSON 对象参数；标注「必填」的字段缺失会被框架拒绝（`ToolArgsError`），不会静默取默认值。
- 返回值是 **GitHub REST 的原始响应体**，字段名与 [GitHub 官方文档](https://docs.github.com/rest) 一致，未做裁剪或改名。只有 `github_get_file` 返回 `{content}`，`github_login` / `github_auth_status` / `github_logout` 返回插件自己的状态对象。
- 除 `github_get_file` 渲染成纯文本外，其余结果都以缩进 JSON 呈现。
- `owner` / `repo` 可以省略，此时用配置里的 `defaultOwner` / `defaultRepo`；两者都没给时工具直接报错（不会猜用户想操作哪个仓库）。
- 写操作（建 issue、评论、合并 PR 等）在调用前先跟用户确认目标 `owner/repo` 与内容；不要编造 issue 编号或 PR 编号。

### 分页、限流与错误

| 项 | 说明 |
|---|---|
| 分页 | `per_page` 最大 100，`page` 从 1 开始。插件不回传 `Link` 头，所以拿到的数组长度等于 `per_page` 时，用 `page + 1` 继续取；不要用超大 `per_page` 试图一次拿完。 |
| 核心限流 | 认证后 5000 次/小时（`GET /rate_limit` 可查余量，用 `github_request` 调）。 |
| 搜索限流 | 仓库/issue 搜索 30 次/分钟，代码搜索 10 次/分钟。不要循环翻很多页。 |
| 401 | 未登录或令牌失效 → 跑 `github_login`，不要向用户索要令牌文本。 |
| 403 | 权限不足（scope 不够）或触达限流；响应体里的 message 会说明是哪一种。 |
| 404 | 仓库名/编号写错，**或者**当前令牌看不到这个私有仓库（GitHub 对无权限的私有仓库返回 404 而不是 403）。 |
| 422 | 参数校验失败，常见于：issue 标题为空、`labels` 里用了仓库中不存在的标签名。 |

### `github_request`

直接调 GitHub REST API，用来覆盖没有专用工具的端点。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `method` | `GET` \| `POST` \| `PATCH` \| `PUT` \| `DELETE` | 是 | HTTP 方法 |
| `path` | string | 是 | API 路径，以 `/` 开头，形如 `/repos/{owner}/{repo}/issues`；**不要**传完整 URL |
| `query` | object | 否 | 查询参数，值为 `undefined`/空串的项会被丢弃 |
| `body` | json | 否 | JSON 请求体，仅 POST/PATCH/PUT 有意义 |

返回：该端点的原始 JSON（204 类无响应体时为 `null`）。

```json
{ "method": "GET", "path": "/repos/octocat/hello-world/issues", "query": { "state": "open", "per_page": 20 } }
```

### `github_get_user`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `username` | string | 否 | 省略时返回当前令牌对应的用户（`/user`），给了则查该用户的公开资料（`/users/{username}`） |

返回：用户对象，常用字段 `login`、`name`、`html_url`、`public_repos`、`followers`、`created_at`。

```json
{ "username": "octocat" }
```

### `github_list_repos`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` | string | 否 | 查某个用户的仓库（`/users/{owner}/repos`），**只含公开仓库** |
| `org` | string | 否 | 查组织的仓库（`/orgs/{org}/repos`），只含当前令牌有权限看到的 |
| `type` | `all` \| `owner` \| `public` \| `private` \| `member` | 否 | 仅在不给 `owner`/`org`（即认证用户自己）时有效 |
| `sort` | `created` \| `updated` \| `pushed` \| `full_name` | 否 | 排序字段 |
| `per_page` | integer | 否 | ≤ 100 |
| `page` | integer | 否 | 从 1 开始 |

省略 `owner` 和 `org` 时走 `/user/repos`，这是唯一能拿到自己私有仓库的入口。

```json
{ "type": "owner", "sort": "pushed", "per_page": 30 }
```

### `github_get_repo`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` | string | 否 | 默认取配置 |
| `repo` | string | 否 | 默认取配置 |

返回：仓库对象，常用字段 `full_name`、`description`、`default_branch`、`private`、`stargazers_count`、`open_issues_count`、`html_url`、`license`。

```json
{ "owner": "octocat", "repo": "hello-world" }
```

### `github_list_issues`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` | string | 否 | 默认取配置 |
| `repo` | string | 否 | 默认取配置 |
| `state` | `open` \| `closed` \| `all` | 否 | 默认 `open` |
| `per_page` | integer | 否 | ≤ 100 |
| `page` | integer | 否 | 从 1 开始 |

**这个端点会把 Pull Request 也列出来**（GitHub 把 PR 视作 issue）。只想要纯 issue 时，过滤掉带 `pull_request` 字段的条目。

```json
{ "owner": "octocat", "repo": "hello-world", "state": "all", "per_page": 50 }
```

按标签、时间过滤，或需要 `since` / `sort` / `direction` 时，用 `github_request`：`GET /repos/{owner}/{repo}/issues?labels=bug&since=2026-01-01T00:00:00Z`。

### `github_get_issue`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` / `repo` | string | 否 | 默认取配置 |
| `issue_number` | integer | **是** | issue 编号（不是数据库 id） |

返回：issue 对象，含 `number`、`title`、`state`、`body`、`labels`、`user`、`comments`、`html_url`。对 PR 编号调用会拿到该 PR 的 issue 视图（不含 `additions`/`deletions`/`head`/`base`）。

```json
{ "owner": "octocat", "repo": "hello-world", "issue_number": 42 }
```

### `github_create_issue`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` / `repo` | string | 否 | 默认取配置 |
| `title` | string | **是** | 不能为空 |
| `body` | string | 否 | Markdown 正文 |
| `labels` | string[] | 否 | 标签名数组；仓库里不存在的名字会导致 422 |

返回：新建的 issue（`number`、`html_url`、`state`）。这是写操作，调用前把标题、正文、目标仓库和用户对一遍。

```json
{ "owner": "octocat", "repo": "hello-world", "title": "登录页 500", "body": "复现步骤……", "labels": ["bug"] }
```

### `github_list_pull_requests`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` / `repo` | string | 否 | 默认取配置 |
| `state` | `open` \| `closed` \| `all` | 否 | 默认 `open` |
| `per_page` | integer | 否 | ≤ 100 |
| `page` | integer | 否 | 从 1 开始 |

返回：PR 数组，字段含 `number`、`title`、`state`、`draft`、`merged_at`、`user`、`head`、`base`、`html_url`。

```json
{ "owner": "octocat", "repo": "hello-world", "state": "open" }
```

单个 PR 的文件清单、提交、评审意见需要走 `github_request`（见下面的配方）。

### `github_get_file`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `owner` / `repo` | string | 否 | 默认取配置 |
| `path` | string | **是** | 仓库内相对路径，如 `README.md`、`src/index.js`（不带开头的 `/`） |
| `ref` | string | 否 | 分支、tag 或 commit SHA；省略时用默认分支 |

返回：`{ "content": "<文本>" }`，渲染为纯文本（空文件显示 `(empty file)`）。

以下情况拿不到内容，别把它当成「文件是空的」：

- 文件超过 1 MB —— contents API 这时返回 `encoding: "none"`，工具输出 `(empty file)`；
- `path` 指向目录 —— 端点返回的是条目数组；
- 二进制文件 —— 解码后是不可读字符。

这些情况先 `github_request GET /repos/{owner}/{repo}/contents/{path}` 看元数据，公开仓库再把返回里的 `download_url` 交给 `web_fetch` 取原文。

```json
{ "owner": "octocat", "repo": "hello-world", "path": "README.md", "ref": "main" }
```

### `github_search_repositories`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `query` | string | **是** | GitHub 搜索语法，如 `dsh plugin language:TypeScript stars:>10` |
| `per_page` | integer | 否 | ≤ 100 |
| `page` | integer | 否 | 从 1 开始 |

返回：`{ total_count, incomplete_results, items[] }`。

常用限定词：`language:typescript`、`stars:>100`、`user:foo`、`org:foo`、`topic:dsh`、`in:name`、`in:readme`、`pushed:>2026-01-01`、`archived:false`。

注意：**只搜仓库**。代码搜索用 `github_request GET /search/code?q=...`（10 次/分钟），issue/PR 搜索用 `GET /search/issues?q=...`。GitHub 搜索结果最多给 1000 条，翻页翻不到底不代表没有。

```json
{ "query": "dsh plugin language:TypeScript", "per_page": 10 }
```

### `github_login`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `method` | `edge` \| `device` | 否 | 省略时：配了 `clientId` 用 `device`，否则用 `edge` |
| `capture` | boolean | 否 | `method: "edge"` 专用：`true` 表示从剪贴板取回并入库 |
| `waitSeconds` | integer | 否 | `method: "device"` 专用：轮询时长，默认 120，最大 900 |

`method: "edge"` 的两次调用：

1. 不带 `capture`：返回 `{ status: "awaiting_token", url, browser, scopes, message }`，浏览器里已打开预选 scope 的令牌页。此时告诉用户「点 Generate token，再点复制」。
2. 用户复制后带 `capture: true`：读剪贴板 → `GET /user` 校验 → 存凭据库，返回 `{ status: "success", login, scope, source }`。

失败时：`{ status: "no_token" }` 表示剪贴板里没有 GitHub 令牌；`{ status: "invalid" }` 表示形似令牌但被 API 拒绝。

**不要要求用户把令牌贴进对话**。`capture` 这条路径就是为了让令牌只经过剪贴板和凭据库。

`method: "device"` 返回 `success` / `pending` / `expired` / `denied` / `error`；`pending` 时把验证地址和一次性代码转告用户，然后带上同样的参数再调一次。

### `github_auth_status`

无参数。返回：

| 字段 | 含义 |
|---|---|
| `authenticated` | 令牌是否有效 |
| `login` / `scope` | 登录身份与令牌 scope |
| `source` | 令牌来源：`credential store` 或 `environment <NAME>` |
| `tokenRejected` | 有令牌但被 API 拒绝（过期/撤销） |
| `tokenEnv` | 凭据引用名，默认 `GITHUB_TOKEN` |
| `clientIdConfigured` | 是否可用设备码登录 |
| `pendingFlow` | 是否有未完成的设备码流程 |

### `github_logout`

无参数。删除凭据库里的令牌，返回 `{ ok: true }`。之后的调用会 401/报未登录，直到重新 `github_login`。

### 常用任务速查

| 用户的说法 | 调用 |
|---|---|
| 「我有哪些仓库」 | `github_list_repos` `{ "type": "owner" }` |
| 「看 octocat/hello-world 的 README」 | `github_get_file` `{ "owner": "octocat", "repo": "hello-world", "path": "README.md" }` |
| 「这个仓库有哪些 open issue」 | `github_list_issues` `{ "owner": …, "repo": …, "state": "open" }` |
| 「提个 issue」 | 先复述标题/正文/仓库 → `github_create_issue` |
| 「最近有哪些 PR」 | `github_list_pull_requests` `{ … }` |
| 「某个 PR 改了哪些文件」 | `github_request` `GET /repos/{o}/{r}/pulls/{n}/files` |
| 「搜一下 DSH 插件」 | `github_search_repositories` `{ "query": "dsh plugin" }` |
| 「我的 GitHub 登录状态」 | `github_auth_status` |
| 「退出 GitHub」 | `github_logout` |

### 没有专用工具时：`github_request` 配方

```jsonc
// 给 issue 追加评论
{ "method": "POST", "path": "/repos/{o}/{r}/issues/{n}/comments", "body": { "body": "补充说明" } }

// 关闭 issue / 加标签
{ "method": "PATCH", "path": "/repos/{o}/{r}/issues/{n}", "body": { "state": "closed", "labels": ["bug"] } }

// 提交 PR 评审
{ "method": "POST", "path": "/repos/{o}/{r}/pulls/{n}/reviews",
  "body": { "event": "COMMENT", "body": "这里需要补测试" } }

// 合并 PR
{ "method": "PUT", "path": "/repos/{o}/{r}/pulls/{n}/merge", "body": { "merge_method": "squash" } }

// 最近提交 / 两个分支的差异
{ "method": "GET", "path": "/repos/{o}/{r}/commits", "query": { "per_page": 10 } }
{ "method": "GET", "path": "/repos/{o}/{r}/compare/main...feature" }

// 列目录（github_get_file 只读文件）
{ "method": "GET", "path": "/repos/{o}/{r}/contents/src", "query": { "ref": "main" } }

// 触发 workflow（令牌需要 workflow scope）
{ "method": "POST", "path": "/repos/{o}/{r}/actions/workflows/ci.yml/dispatches", "body": { "ref": "main" } }

// 新建或更新文件（content 必须是 base64；更新已有文件要带 sha）
{ "method": "PUT", "path": "/repos/{o}/{r}/contents/docs/NOTES.md",
  "body": { "message": "docs: add notes", "content": "IyBOb3Rlcwo=", "branch": "main" } }
```

`GET /rate_limit`（无参数）可以先看剩余额度，再决定批量操作要不要拆开。

### 已知坑

- **issues 列表包含 PR**：过滤 `pull_request` 字段。
- **私有仓库无权限返回 404**，不是 403 —— 别据此断定仓库不存在。
- **文件 > 1 MB 拿不到内容**：见 `github_get_file` 的说明。
- **搜索最多 1000 条**，且限流更紧（30 次/分钟，代码搜索 10 次/分钟）。
- **`per_page` 上限 100**，超过会被 GitHub 夹到 100。
- **GitHub Enterprise Server** 要把 `baseUrl` 换成 `https://<host>/api/v3`（此时 `github_search_repositories` 等搜索端点仍需 GHES 支持）。

## 配置

配置写在 profile 的 `cordis.patch.yml` 中 `github-bridge-new` 这一行的 `config` 下，键与默认值：

| 键 | 默认 | 说明 |
|---|---|---|
| `tokenEnv` | `GITHUB_TOKEN` | 存放令牌的凭据引用名 |
| `baseUrl` | `https://api.github.com` | REST 端点（GHES 时改） |
| `oauthBaseUrl` | `https://github.com` | 登录与设备码用的主机 |
| `clientId` | 空 | OAuth App client id，填了才启用设备码登录 |
| `scopes` | `repo` | 登录时申请的 scope |
| `browser` | `msedge` | 登录页使用的浏览器（`msedge` / `chrome` / `firefox`） |
| `defaultOwner` / `defaultRepo` | 空 | 工具省略 owner/repo 时的默认值 |

## 来源与许可

本仓库是 **`dsh-github-bridge`** 的衍生作品。上游信息：

| 项 | 值 |
|---|---|
| 上游源码 | <https://github.com/gaolei-mark43/dsh-github-bridge>（MIT） |
| 取材版本 | 上游 `main` 的 commit `959de3cf233c38c5974a6771aeb46d75c13ab83d`（`0.1.1`，2026-08-17） |
| npm 包 | [`dsh-github-bridge`](https://www.npmjs.com/package/dsh-github-bridge) `0.1.1`，npm 发布者 `leigao6` |
| 上游功能 | OAuth 设备码登录 + `github_*` 工具 + 设置页认证卡片 |
| 介绍文章 | 夜雨飘零《[dsh-github-bridge：连接 DSH 与 GitHub 的插件](https://blog.yeyupiaoling.cn/article/1788301013855)》，2026-09-02 |

本分支在 `0.1.1` 的源码基础上按 DSH `0.2.2` 重写，改动见下表。上游维护者身份未在公开资料中单独署名（该介绍文章也有同样的说明），因此这里按仓库所有者 `gaolei-mark43` 与 npm 发布者 `leigao6` 分别记录。

沿用上游的 MIT 许可，见 [LICENSE](LICENSE)。仓库图标为本仓库自绘，不含第三方商标。

### 相对上游的改动

| 方面 | 上游 `0.1.1` | 本分支 `0.2.0` |
|---|---|---|
| DSH 版本 | `0.1.0-rc.6` 系列 | `0.2.2`（`@deepseek-ai/*` 0.2.2-rc.5） |
| 配置持久化 | `settingsNamespace` + `settings.update`（新版已移除该 API） | 读 profile 行的 `config`；不再写自己的 settings 命名空间 |
| 令牌存储 | `credentials.resolve(name)` + `set(name, token)` | `credentialRef()` 品牌引用 + `credentials.resolve/set/unset` |
| 设置页卡片 | 自带客户端卡片（`settings.plugin.item`） | 已移除（新版设置页由 Config 表单驱动），插件目前是 Host-only |
| 登录方式 | 仅设备码 / 手动粘贴 | 新增浏览器登录（打开预填 token 页 + 剪贴板取回校验） |
| 显示元数据 | 无 | `locale/zh.json`、`locale/en.json`、`icon.svg`、`docs/DETAIL.md` |
| HTTP 路由 | `/github-bridge/*` 若干写路由 | 无（不再对外暴露认证接口） |
| 包名 / 行 id | `dsh-github-bridge` | `dsh-github-bridge-new` / `github-bridge-new` |

## 限制

- 登录路径需要交互式桌面（浏览器 + 剪贴板）；
- 默认按 classic token 的 `repo` scope 设计；改 `.github/workflows/` 文件还需要 `workflow`；
- 每个 `tokenEnv` 只保存一个令牌，重新登录会覆盖；
- 尚未提供设置页界面，配置需要改 profile 层的 patch。
