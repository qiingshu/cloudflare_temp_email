# 收件地址和前端状态维护

本次基于已部署的定制产物增量修改。仓库的旧 Admin.vue 不含当前管理会话和退出实现，禁止用旧构建覆盖现有认证流程。生产管理组件的可见条件由 runtime-replacements.json 中的 admin 条目维护，使用与密码弹窗互斥的条件。index 只合并正在进行的设置请求，完成或失败后均释放。

Worker 基线 3684485b-6126-4f4d-87d3-c9009c43b00c，候选 72a4987f-409c-42ba-acc6-072f4989e3d4。只替换 index.js 中 worker 列表的字面量。每个原串必须唯一。发件人、原始邮件、JWT 和绑定检查不做大小写转换。保留原有转发逻辑和 Telegram 逐个发送的异常隔离。

Pages 基线 21278af0-1560-4334-9055-25ddea27e9e9。沿用完整清单，仅替换以下资源。每个替换项按原串唯一匹配，新值作字面量处理。

- /assets/index-auth-20261109-telegram-9c6f08af-inbox-20261115-loginnotice20261115-dark20261201.js 从 c7d09d7422fe94e9d9c63cf98945efd4 更新为 c9f51ee4017d1cc8ebfe6846ad20a13e
- /assets/Admin-auth-20261109-telegram-9c6f08af-inbox-20261115-loginnotice20261115-dark20261201.js 从 98c87bc0f9116a6163d3adb35c79b0d0 更新为 d43a5363898b170828097fda89e7685d

验证覆盖混合大小写来信、原始发件人与邮件正文保留、绑定和未绑定的 Telegram 查询，以及手机宽度下的首页设置请求数和管理员登录前后按钮。无数据迁移。回退时分别恢复以上基线部署。
