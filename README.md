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

## 工具

| 工具 | 作用 |
|---|---|
| `github_request` | 任意 GitHub REST 调用 |
| `github_get_user` | 用户信息 / 当前登录用户 |
| `github_list_repos` | 用户或组织的仓库列表 |
| `github_get_repo` | 仓库详情 |
| `github_list_issues` / `github_get_issue` | issue 列表 / 单个 issue |
| `github_create_issue` | 新建 issue |
| `github_list_pull_requests` | PR 列表 |
| `github_get_file` | 读取文件内容（解码后） |
| `github_search_repositories` | 仓库搜索 |
| `github_login` / `github_auth_status` / `github_logout` | 登录状态 |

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
