# 环间相册 · Huanjian Album

装进小米手环 10 的本地相册快应用（Xiaomi Vela JS 应用 / `.rpk`）。
2 列缩略图网格 → 全屏看图（左右滑动翻页 · 铺满后可拖动看被裁掉的画面 · 双指捏合 1~4 倍 / 双击 2.5 倍放大 · 放大后单指拖动看细节）→ 一键自动放映，全程不依赖手机。

| 项目 | 说明 |
| --- | --- |
| 包名 | `com.huanjian.album` |
| 版本 | v1.0.5（versionCode 6） |
| 适配设备 | 小米手环 10（212×520 胶囊屏，`designWidth: 212`） |
| 运行形态 | Vela JS 快应用（`.rpk`，含 `.jsc` 字节码） |
| 手环端安装包 | `dist/com.huanjian.album.release.1.0.5.rpk`（约 160 KB，6 张示例照片 + 手机传图） |
| 手机端 App | `..\huanjian-sender\huanjian-sender-1.0.0.apk`（45 KB，选图后蓝牙直推手环） |
| 界面预览 | `preview/preview.html` / `preview/ui-preview.png` |
| 设计说明 | `DESIGN.md` |

## 两种换照片的方式

**A. 手机直接传（v1.0.5 起，推荐）**：手环上打开「环间相册 → 传照片」，手机装 `huanjian-sender-1.0.0.apk`，选图点发送，照片直接落到手环，**不用重装 rpk**。

**B. 打包进安装包**：下面的三步换照片流程仍然可用，适合一次性装很多张。

环境：Node.js ≥ 16、Python 3 + Pillow（`pip install pillow`）。首次使用先在工程目录执行一次 `npm install`。

```bash
# 1) 把照片（jpg/png/webp…）放进一个文件夹，例如 samples/photos
#    文件名排序即相册顺序，文件名去掉序号前缀后作为图片标题
python tools/pack_album.py --photos "D:/我的照片"

# 2) 重新打包 release rpk（自动签名、编译 .jsc）
npm run release

# 3) 用手机端工具把 dist/com.huanjian.album.release.1.0.5.rpk 装到手环
```

常用选项：

```bash
python tools/pack_album.py --photos <目录> --mode cover   # 居中裁切铺满 212x520（默认 fit 保留整幅画面）
python tools/pack_album.py --photos <目录> --quality 80   # 调低大图 JPEG 质量，进一步减小安装包
node tools/smoke-test.mjs                                 # 页面逻辑冒烟测试
```

> 更新相册后重新安装前，请把 `src/manifest.json` 里的 `versionCode` 加 1，否则部分安装器会判定为同一版本。

## 查看页手势（v1.0.5）

| 操作 | 效果 |
| --- | --- |
| 适配 1× 单指左右拖 | 图片跟手位移（6px 死区 + 0.85 阻尼）；松手等效位移 >46px 翻上一张/下一张（循环），否则回弹 |
| 铺满 1× 单指拖 | 平移看被裁掉的画面；拖过图片边界再多拖 46px 翻页；未过阈值松手吸附回边界内 |
| 双击画面 | 1× ↔ 2.5× 放大/还原（以双击位置为焦点），放大后单指拖动看细节 |
| 放大/铺满拖动到尽头 | 图片边缘可再拖进屏幕 40px，胶囊屏圆角裁掉的极限边角也能看见；松手吸附回位 |
| 单击画面 | 显示 / 隐藏信息层（页码、标题、返回/播放/铺满按钮） |
| 右滑（系统返回手势） | 1× 时 = 上一张（循环，一次手势只退一张）；放大时只回正不跳图（防误跳） |
| 右滑被系统吞掉 | 触摸流被系统截走后 120ms 内自动回正，无需再点一下；`touchcancel` 到达时立即回正 |
| 返回 | 点信息层里的「返回」按钮退出查看页（右滑不再退出） |

> 双指捏合在小屏真机上不可靠（捏合代码仍保留，作备选），放大请用「双击」。

## 安装到小米手环 10

`.rpk` 用的是自签名证书（`sign/certificate.pem`），不是小米官方签名，需要通过支持第三方快应用的手机端工具（如「表盘自定义工具」的「快应用管理 / 安装快应用」、Astrobox 等）经蓝牙推送到手环；或使用小米 AIoT-IDE 的调试通道。安装后在手机「小米运动健康 → 手环 → 应用管理」里即可看到「环间相册」图标。

## 工程结构

```
huanjian-album/
├── src/
│   ├── manifest.json          # 应用配置（包名、212 设计宽度、页面路由、file/interconnect/storage/vibrator 权限）
│   ├── app.ux                 # 应用生命周期
│   ├── pages/index/index.ux   # ① 相册首页：缩略图网格 + 开始放映 + 空状态
│   ├── pages/importer/importer.ux # ② 手机传照片页（收帧 / 落盘 / 进度环 / 心跳）
│   ├── pages/viewer/viewer.ux # ③ 全屏查看页：滑动翻页、双击放大/拖动平移、越界余量看边角、返回拦截、信息层、播放/暂停、铺满/适配
│   └── common/
│       ├── logo.png           # 192×192 图标（tools/gen_icon.py 生成）
│       ├── album-data.js      # 内置照片清单（pack_album.py 生成）
│       ├── transfer.js        # 手机→手环协议 + 分片会话
│       ├── local-album.js     # 本地目录扫描 / index.json 读写
│       ├── photos/NN.jpg      # 查看用图（fit: ≤212×520；cover: 212×520）
│       └── thumbs/NN.jpg      # 96×96 圆角缩略图用的 128×128 方图
├── tools/
│   ├── pack_album.py          # 照片打包脚本（缩放/裁切/EXIF 摆正/生成清单(含 w,h)/容量提醒）
│   ├── gen_icon.py            # 图标生成
│   └── smoke-test.mjs         # 页面逻辑冒烟测试
├── sign/                      # 自签名证书（release 打包用，可自行替换）
├── samples/photos/            # 6 张示例照片（已打包进示例 rpk）
├── preview/                   # 界面预览（HTML + 2x 截图）
├── dist/                      # 构建产物 *.rpk
└── DESIGN.md                  # 设计说明（固件依据 / 视觉规范 / 交互 / 风险）
```