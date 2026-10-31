# 归档 · 2026-10-31

本目录是工作区阶段性整理的**归档区，不是垃圾箱**。所有内容都是"移动"进来的，可原样还原。

## 内容

| 子项 | 来源 | 说明 |
|---|---|---|
| 根目录散落文件（155 个） | `d:\训练数据\*` | 一次性审计/校验/扫描脚本（`audit_*` `verify_*` `scan_*` `create_creatives*` `guess*` `probe_*`）、BP 改稿脚本（`edit_bp_deck_v11/v12/v14/v15.py`、`patch_bp_deck_*`）、各类 `.log/.out/.err/.txt/.html` 输出物 |
| `mirrors\`（162 个） | `openrtb-bidder\**\*改前备份*` | 按**原相对路径**镜像存放，逐个对应 `openrtb-bidder` 内的原位置 |
| `_manifest.txt` | — | `文件名<Tab>原绝对路径`，用于还原根目录那批 |
| `_manifest_mirrors.txt` | — | `相对路径<Tab>原绝对路径`，用于还原 mirrors 那批 |

## 还原方法

```powershell
# 根目录那批
Get-Content 'scripts\_archive\2026-10-31\_manifest.txt' | ForEach-Object {
  $f = $_ -split "`t"; Move-Item -LiteralPath (Join-Path 'scripts\_archive\2026-10-31' $f[0]) -Destination $f[1]
}
# mirrors 那批（路径已保持相对结构）
Get-Content 'scripts\_archive\2026-10-31\_manifest_mirrors.txt' | ForEach-Object {
  $f = $_ -split "`t"
  Move-Item -LiteralPath ('openrtb-bidder\' + $f[0].Replace('openrtb-bidder\','')) -Destination $f[1]
}
```

> 注意：`mirrors\` 里的 162 个文件**原先已被 git 跟踪**，移动后 `git status` 会显示为 `D`。
> 这是预期的——请在本目录内容 `git add` 之后，用同一次提交归档，不要单独提交删除。

## 不在本目录、另行处理的内容

- **冷归档（工作区外）**：`d:\_offworkspace\`
  - `BaiduNetdiskDownload\` 16.6G 软考课程视频（与项目无关）
  - `ml-pipeline-cold\` 12.7G 训练原始集（criteo / tencent）+ 中间模型（criteo / alimama / unified_pretrained / _superseded）
  - 线上实际使用的模型仍在 `openrtb-bidder\models\production.esmm.json`；ml-pipeline 侧保留 `reallog_*` 与 1m/200k 样本
- **凭据明文**：就地改名加 `.secret` 后缀（`_admintoken.txt.secret` 等），已写入两侧 `.gitignore` 的 `*.secret`
