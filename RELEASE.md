## v0.11.0（2026-12-29）

### 新增

- 提供账号登录、注册与管理后台，保留首页的界面风格。
  - 首次登录自动创建管理员，支持邮件验证、找回密码和修改个人昵称。
  - 后台支持用户管理、积分调整与流水、操作日志、网站设置及多语言公告。
  - 网站设置支持邮件配置、注册开关、每日签到积分和首选配置。
- 支持站点配置下发与积分生图。
  - 管理员可配置多个生图渠道、获取模型列表、设置各模型的积分消耗并隐藏服务商名称。
  - 登录用户可使用站点下发的配置，地址和密钥仅保存在服务端；个人 API 配置继续使用自己的密钥。
  - 生图任务在刷新或关闭页面后继续处理，重新进入可恢复结果；失败时退回对应积分，结果待确认的任务可由管理员核对。
- 支持全站、单用户及指定用户的生图并发限制，达到上限时拒绝新请求且不扣积分，账号页显示有效个人并发。

### 变更

- 项目专注于 Web 应用，移除桌面端与 Docker，使用单个 Node.js 进程提供前后端服务，数据保存在 SQLite 中。
- 调整账号与积分页布局，登录、注册、用户编辑和昵称修改复用弹窗，签到与积分流水使用子选项卡。
- 操作指南、项目链接、问题反馈及更新检测指向 NuoXianTech 仓库，关于页保留 CookSleep 并追加 nuoxi4n 署名，移除应用中的赞助入口。

---

## v0.11.0 (2026-12-29)

### Added

- Added account sign-in, registration, and an admin panel using the home page’s visual style.
  - The first sign-in creates an administrator, with email verification, password recovery, and nickname editing available.
  - The admin panel supports users, credit adjustments and history, audit logs, site settings, and multilingual announcements.
  - Site settings include email configuration, registration control, daily check-in credits, and a preferred configuration.
- Added site configurations and generation with credits.
  - Administrators can configure multiple generation channels, fetch models, set model credit costs, and hide provider names.
  - Signed-in users can use site configurations while URLs and keys stay on the server; personal API configurations continue to use their own keys.
  - Generation continues after refreshing or closing the page, with results recoverable on return; failures refund the corresponding credits, and administrators can reconcile unconfirmed results.
- Added site-wide, per-user, and individual generation concurrency limits, rejecting new requests without charging when a limit is reached and showing the effective personal limit on the account page.

### Changed

- Focused the project on the Web app, removed desktop and Docker support, and serve the frontend and backend with one Node.js process and SQLite storage.
- Updated account and credits layouts, reused dialogs for authentication, user editing, and nickname editing, and separated check-in and credit history into tabs.
- Directed the guide, project links, issue reports, and update checks to the NuoXianTech repository, kept CookSleep’s attribution alongside nuoxi4n, and removed sponsorship links from the app.
