# 深色模式纯文本阅读最小修复

来源：上游 PR https://github.com/dreamhunter2333/cloudflare_temp_email/pull/1268，已合并，固定补丁提交 8b7eab4ec465da171757c50d4c5073db18ed70d4。

纯文本邮件直接使用现有 Vue 文本节点，不进入 HTML/iframe 白底容器；HTML-only 始终按 HTML 显示；双格式邮件保留用户选择且仅此类显示切换按钮。附件不计作正文格式。桌面与移动抽屉同时适配。现有清洗、iframe sandbox、附件生成和登录逻辑保留。

仅将 mail-parser-wasm 从 0.2.1 固定至 0.2.4，利用其原始 bodyFormat getter，不二次解析 MIME。保留现有 PostalMime 回退与纯文本转义。解析完全失败时明确回退原文文本显示。

生产前端基线：Pages 53de2ef3-c413-4ba1-b6ee-c7325a8b7947，Git 87498aec226b789013f9ca2db6752be5a503e4bf。基于此版本可达资源增量发布，原资源 URL 字节保持一致，新解析器和受影响模块使用新文件名。runtime.patch 记录主模块变化；baseline-sha256.json 记录基线。Worker、D1、KV、密钥、邮件数据不变。

验证：源码及实际候选 processItem 均使用发布包真实 WASM，覆盖纯文本、HTML、双格式、HTML+文本附件、文本+HTML附件五类；核对格式、附件数量与既有 HTML 过滤。两套显示 getter 覆盖两种初始偏好、双格式切换、切换为单一格式后的自动显示。核对桌面/移动切换按钮条件、旧资源字节和新增模块语法。

本次浏览器运行环境缺少可执行浏览器且下载不可用，未完成浏览器视觉或 iPhone 实机验收。测试使用隔离 DOM 和样本邮件，未读取或修改真实邮件。

回滚：仅恢复上述 Pages 基线；无需回滚 Worker 或数据库。
