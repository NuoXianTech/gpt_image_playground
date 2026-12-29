## v0.11.1（2026-12-30）

### 新增

- 「管理后台 → 图片管理」支持查看站点配置生成的图片、提示词和过期时间，并可删除服务器副本。
  - 「网站设置 → 图片保留时长」默认为 24 小时，可设为 1–720 小时，仅对新图片生效。
  - 图片过期或删除后，已保存在浏览器中的图片和积分记录不受影响。
- 「管理后台 → 概览」新增注册用户数、累计生图张数、24 小时成功率和平均耗时。
  - 可按 24 小时、7 天或 30 天查看调用趋势和成功、失败次数。一次请求生成多张图片只计一次调用。
  - 新增签到天数、成功生图次数和积分余额排行榜，各显示前 10 名。
- 「配置管理 → 编辑 → 错误处理」支持按 HTTP 状态码设置图片详情中的错误提示和自动退款规则。
  - 提交生图请求时遇到 HTTP 4xx 或 5xx 错误，默认退回积分。关闭自动退款的请求转入「生图核对」。

### 变更

- 站点配置生成的图片由服务器临时保存，导出和云同步中的新图片链接指向本站。个人 API 配置仍直连上游，图片不进入站点图片管理。
- 站点生图按成功保存的张数结算，未保存的部分自动退回积分。
- 「设置 → 账号」以「当前占用/个人上限」显示并发。站点配置的单次出图数量同时受模型和个人并发上限约束。
- 生图操作日志显示配置名称，上游报错时附带 HTTP 状态码。
- 邮箱验证和密码重置统一使用弹出提示，重置成功后自动返回登录界面。

### 修复

- 修复待核对任务持续占用并发名额，导致用户无法继续生图的问题。
- 修复重复核对时相反决定仍提示成功的问题。迟到的生图结果不会覆盖已生效的核对决定。
- 修复异步任务完成或退款时操作日志丢失提交者 IP 的问题。
- 修复删除图片失败后原图或缩略图可能丢失的问题。
- 修复生图配置异常时网站信息、注册和验证码邮件可能不可用的问题。

---

## v0.11.1 (2026-12-30)

### Added

- Administrators can view images generated with site configurations, inspect prompts and expiration times, and delete server copies in “Admin panel → Images”.
  - “Site settings → Image retention” defaults to 24 hours. Changes apply only to new images and can range from 1 to 720 hours.
  - Expiration and deletion leave images already saved in the browser and credit history intact.
- “Admin panel → Overview” now shows registered users, total images generated, and the 24-hour success rate and average generation time.
  - View request trends and success and failure counts over 24 hours, 7 days, or 30 days. A request counts once even if it generates multiple images.
  - Three leaderboards show the top 10 users by check-in days, successful generation requests, and credit balance.
- “Configuration management → Edit → Error handling” lets administrators set messages for image details and automatic refund rules by HTTP status code.
  - HTTP 4xx and 5xx errors during submission trigger a refund by default. Requests with automatic refunds disabled go to “Generation reconciliation”.

### Changed

- The server temporarily stores images generated with site configurations. Exports and cloud sync use site URLs for these new images. Personal API configurations still connect directly to the provider and keep images out of the admin panel.
- Site configurations charge only for images saved successfully and automatically refund the difference.
- “Settings → Account” shows current usage alongside the personal concurrency limit. Both the model and the personal limit cap the number of images per site request.
- Generation logs show the configuration name and include the HTTP status code for upstream errors.
- Email verification and password resets now use pop-up notifications. A successful password reset returns you to sign-in.

### Fixed

- Requests awaiting reconciliation no longer occupy concurrency slots or prevent new requests.
- Conflicting reconciliation decisions no longer report success. Late results cannot override a confirmed decision.
- Async completion and refund logs now retain the IP address recorded at submission.
- Fixed an issue that could cause a failed deletion to remove the original image or its thumbnail.
- Invalid generation settings no longer disrupt public site information, registration, or verification emails.
