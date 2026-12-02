# iOS ShareExtension 极严格沙箱红线

> 验证命令：`make lint-redlines && make lint-ios && make test-ios`（完整端侧规约见 [ios/AGENTS.md](../AGENTS.md)）。

1. **内存与超时生死线**：运行期内存峰值严格受控于 `<= 15 MB`，公开免登源原生网络直抓必须在 `<= 2.5 s` 内完成或超时降级收起。
2. **物理禁用模块（静态扫描强制阻断）**：本目录下严禁出现 `import WebKit`、`import Vision`、`import SQLite3` 或 `import SQLCipher`。
3. **禁止连接数据库（防 `0xdead10cc` 强杀）**：扩展进程严禁打开任何 SQLite 数据库文件；所有抓取结果或待授权任务一律读取 `App Groups` 收件箱公钥单向密封为 `tmp_<uuid>.env`，执行 `fsync` 后原子重命名为 `ready_<ts>_<uuid>.env` 投递至 Inbox 目录并立即退出。
4. **零凭证隔离**：本扩展不包含主程序独占 Keychain 访问组权限，严禁尝试读取任何用户第三方站点登录凭证。
