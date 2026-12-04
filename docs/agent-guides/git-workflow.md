# Git 工作流

仅在任务要求创建提交或发布版本时读取本文件。

## 提交信息

使用 Conventional Commits：`type(scope): description`。

示例：

- `feat(barcode): 添加批量校验`
- `fix(print): 修复标签分页偏移`

## 提交前

- 按[验证规则](verification.md)运行与改动范围对应的检查。

## 发版与公钥轮换

- Tag（如 `v0.1.3`）必须与 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 版本一致。
- Tauri updater 仅支持单个内嵌公钥。若未来必须轮换签名公钥，须先发布一版「仍由旧私钥签名、但内嵌新公钥」的过渡版本，待存量客户端升级后再切换 CI 签名私钥；切勿在同一版本同时更换公钥和私钥。
