# 管理员系统通知模板（2026-11-15）

仅改发件人地址为 user1@example.invalid，保留 Admin；额度通知标题/正文中英并存，追加请勿回复及 user2@example.invalid 联系提示。旧通知不改。通知仍直接写入收件箱，不新增外部发送、收件路由或邮箱，不改权限/额度机制。

源码2文件。线上以版本redacted-b68d10d417的单模块包为基线，仅执行runtime-replacements.json列出的文字替换；hashes.json记录前后SHA256。新候选redacted-e737a91663。保留现有所有绑定、兼容日期和运行配置，Pages不动。

验证：候选模块语法检查通过；实际通知函数及后台处理函数配合mimetext3.0.27和postal-mime完成开启/关闭两种MIME往返解析，发件人Admin/user1@example.invalid、双语标题/正文、额度1000及双语联系提示均正确。数据库使用桩，未修改真实额度或产生真实通知；无全站复核。

回滚仅将email流量恢复redacted-b68d10d417。新旧版本均不修改历史邮件。
