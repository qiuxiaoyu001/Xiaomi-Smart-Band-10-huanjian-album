# 交接 · 2026-12-18 23:3x · 1.1.6（212 宽）

## 真机结论（1.1.5 / 424 宽）
- 旧的四条细横条纹消失 → 4:2:0 编码生效
- 换成块状马赛克 + 顶部青带 + 底部绿带 + 品红底 → 424 宽触发手环解码色度 stride 错位

## 本轮改动（只动手机端，手环 rpk 不重发）
- PhotoPrep.MAX_W/MAX_H = 212/520，MAX_BYTES = 300KB
- 去掉 steps 三档降尺寸循环，只出一次
- 新增 downscale()：逐级减半再收到目标，等价盒式平均，不碎字
- 新增 sharpenLuma()：只锐化 NV21 的 Y 平面，v=c+(c-avg)*3/5，色度零改动
- diag 打印移到 recycle 之前（否则 src= 段丢失）
- versionCode 8 / 1.1.6；Proto.MAX_SIDE 900→520

## 交付
- outputs/huanjian-sender-1.1.6.apk 53,725 B vc8
- SHA-256 F87426D3F7F2703C565115F2EEC37B418574C37B2EA01B535D43D9CE2C1E9F5B
- 证书 592012d5… 与 rpk 同指纹；冒烟 183 项全过

## 下一步若仍偏色
改成灰度 JPEG（单分量 SOF0，自己写基线编码器），没有色度通道就无从偏色。

---

# 环间相册 · 交接记录（HANDOFF）

> 更新时间：2026-12-18 · 当前版本：**v1.0.11**（versionCode 12）· 手机端 **v1.1.5**（versionCode 7）
> 结论：真机已确认「点第 N 张 = 看第 N 张 ✅」「删除 ✅」「画质清楚 ✅」。本轮（手机端 1.1.5）只修 1.1.4 引入的**整张品红偏色**，手环 rpk 不动。

## 可交付物

| 路径 | 说明 | SHA-256 |
| --- | --- | --- |
| `C:\Users\dai\Documents\Codex\2026-12-18\1\outputs\com.huanjian.album.release.1.0.11.rpk` | 手环端，175,392 B，versionCode 12 | `65547F2A4CD302B0A1DBA0753DF9502FFF165FE9DECF70086B17E7CA7BD51683` |
| `C:\Users\dai\Documents\Codex\2026-12-18\1\outputs\huanjian-sender-1.1.5.apk` | 手机端，53,725 B，versionCode 7，证书 `592012d5…` 与 rpk 同指纹 | `7DB136CC429C85BB99D55256777FB24BA60C22B02615E133851D2738F3EE010F` |
| `C:\Users\dai\Documents\Codex\2026-12-18\1\outputs\huanjian-sender-1.1.4.apk` | 上一版，49,629 B，versionCode 6，**有品红偏色**，仅对照/回滚 | `95D6982EB83F8E0B218D81D97FB089062A643BC60CAB5082000EBFCCA4E317BF` |
| `C:\Users\dai\Documents\Codex\2026-12-18\1\outputs\com.huanjian.album.release.1.0.10.rpk` | 上一版，174,718 B，versionCode 11，回滚用 | `6AB267A44E6FEF555DBFA1362E0EA1E06B1EF8B2C9FA4F6DFDF5E9201CEE4B21` |

工作副本：
- 手环端 `work\huanjian-album`
- 手机端 `work\huanjian-sender`（Java，无 Gradle，纯 `build.ps1`）

## v1.1.5 修了什么（品红偏色，手环端不动）

真机（1.1.4）：分辨率够了（「清楚了点」），但整张 **品红底、白纸发粉、黑字发绿、横向彩条**；内置 6 张正常。

根因：三件事同时出现（白变粉 / 黑变绿 / 横条）正是「解码器把亮度平面 Y 当色度 Cb/Cr 读」的数学结果
（Y=255→RGB 255,122,255；Y=0→0,134,0）。这个前提只有一个来源：**手机出图的色度采样结构
和手环解码器的假设不一致**。核过内置 6 张的 SOF：`3comp + Y2x2/Cb1x1/Cr1x1`（标准 4:2:0 + JFIF）；
1.1.4 把 q 从 88 抬到 92，编码器换到了不同构的档位。

修法（`PhotoPrep.java`）：
1. 不再依赖 `Bitmap.compress` 自己选采样：**ARGB→NV21**（2×2 平均取一个色度）→ `YuvImage.compressToJpeg`（libjpeg，固定 h2v2、只写 JFIF、无 ICC/APP14）。
2. **`is420()` 逐字节自检**：出图后读 SOF 采样因子，不是 `Y2x2/Cb1x1/Cr1x1` 就整张换 Skia q88 重编（q≤88 是 1.1.3 验证过颜色正常的档位），非 4:2:0 绝不放行。
3. `drawColor(Color.WHITE)` 铺白底（1.1.4 漏了铺底，JPEG 无 alpha，透明区会按预乘黑合成）。
4. 解码 `inPreferredColorSpace=sRGB`、目标位图 `setColorSpace(sRGB)`，挡 HEIC 的 P3 / 10bit。
5. 输出宽高 `even()` 取偶数，4:2:0 的色度块不踩边。
6. 日志区每次压缩打一行 `第 N 张编码 420:3comp Y2x2 Cb1x1 Cr1x1 jfif 58KB src=sRGB` —— 开头是 `420` 才对；若是 `4:4:4!`，把那一行发回来。

**已验证**：NV21 往返公式（平滑色块 maxErr=3、纯白 255,255,255、纯黑 0,0,0、128 灰不变）；手环冒烟 183 项全过；APK versionCode 7 / 1.1.5、证书指纹与 rpk 一致。

**手环上已经偏色的那张不会自己好**：那是 1.1.4 编出来的坏 JPEG，删掉重传。

## v1.0.11 修了什么（排序 + 画质）

真机复测 1.0.10：点谁看谁 ✅、删除 ✅。紧接着暴露两条：

1. **传得越晚排得越靠后**。`buildLocalPhotos` 是 `String(b.name).localeCompare(String(a.name))` 纯名字倒序，
   而手机文件名前缀是 `毫秒 % 1e8` 的 36 进制 → 27.8 小时回绕，名字大不等于时间新。
   改：按 `index.json` 的 `t` 倒序（importer 从 1.0.9 起每张都写），无 `t` 退 `file.list` 的 mtime，都没有才垫底。
   特意**不从取模文件名反推时间**：那是 ±13.9 h 的猜测，会把老图顶到新图前面。
2. **画质糊到看不清二维码**。`PhotoPrep` 把图缩到 212×520（正好等于屏宽，1 源像素对 1 屏像素），
   再 `q=88→46` 压到 ≤260 KB。改成 `424×900`（2 倍屏）、`q=92→66` 先保分辨率再退质量、上限 560 KB；
   `inSampleSize` 的 `&&` 条件改按目标比例算（旧写法长图会采过头）；
   `Proto.MAX_SIDE` 520→900；文件名前缀改完整毫秒 36 进制。
3. **手环端必须同步改**：viewer 的 `baseScale()` 原写死「适配=1」，424 宽的图会左右各裁 106 px。
   现按 `min(212/w, 520/h)`（适配）/ `max(...)`（铺满）算。
4. 冒烟 173 → **183 项**：新增排序三条、mtime 两条、424 宽缩放五条。

**旧图不会自动变清晰**：1.1.4 前传的已经是 212 宽压过的，要清楚只能重传。

## v1.0.10 修了什么（点开乱图 + 删除）

- **点第 7 张显示第 1 张**：viewer 首帧只有 6 张内置，`start=6` 被夹成 0 并立即渲染；本地照片异步到齐后没有补跳。现改为 `_pendingStart` 挂起，`reloadLocal` 合并后按原 index 跳过去。
- **删除**：底部第 4 个按钮。本地照片「删除 → 确认」两段式，删文件 + 清 index.json 条目 + 就地刷新清单；内置照片按钮为灰「内置」，只提示不删。
- **`deleteLocal` 多根**：先试条目自带 `src`，再退 `internal://app|files|cache`，删成功才写索引。
- 冒烟从 155 项加到 **173 项**，新增「点第 N 张=看第 N 张」「内置只读/本地可删」「deleteLocal 多根」三组。

## v1.0.8 修了什么（write-throw）

真机：手机端 `手环端已就绪` 连续出现、`回执 20` 在涨，但手环第一片就 `write-throw`，0%。

`write-throw` 是 `file.writeArrayBuffer` 的同步异常，两条诱因都命中：

1. 首片同时传 `position:0` + `append:false`，Vela 上互斥；
2. 目标路径 `internal://app/album/` 子目录建不出来（`mkdir` 的 `recursive` 部分固件不支持）。

改法（不是再修参数，是换掉写盘策略）：

- 分片只进内存（整份 ≤ 4 MB），`end` 时**一次整份写盘**，位置恒为 0，永不 append；
- 写入前先用 1 字节探针试 `internal://app` → `internal://files` → `internal://cache`，成功才定 `dirBase` 并回 `ready`；
- `writeRaw` 按「position+ArrayBuffer → 纯 ArrayBuffer → position+Uint8Array → 纯 Uint8Array → append」逐级退化，每级 900 ms 超时；
- `move` 失败退化成「用正式文件名再写一遍」；
- `err.code` 带退化路径与异常原文，手环页显示「写盘被拒（原因）」，手机日志同步可见；
- 重复 `end` 幂等回 done；字节不齐给 1.2 s 补片窗口后才判 `size-mismatch`。

## v1.0.7 修了什么（no-session 三重根因）

真机上手机端「手环没应答」但仍「正在发送 1/1」，手环端「接收失败：no-session」「本次已收 0 张」。
签名、权限、包名三层都已通过，真实原因有三条：

1. **手机端 `Frame.parse` 不解 `{data:"..."}` 包装层**：手环发的 hello/ready/ack 全被当垃圾丢掉，
   手机永远收不到回执 → 表现就是「手环没应答」，但 chunk 照样能发出去。
2. **手机发完 begin 立刻灌 chunk**：手环正在 `mkdir` / 删 `.part`，第一片落在 `cur` 未就绪时 → `no-session`。
3. **丢 ack 后重发同一 seq 被判 `bad-seq`**：一次重发就把会话打死，后续所有片全 `no-session`。

1.0.7 追加的竞态修复：`ensureDir` 先建目录再回 ready；`chunk` 加 ready 门闩与写盘锁
（未就绪/写盘中的片静默丢弃，不回 err）；`end` 抢跑时挂起后自动收尾；`need` 帧限流 1.5 s。
手机端 1.1.3 追加：begin 重推 3 次、任何 err 整张重传一次、`ackedSeq` 只前进不回退。

## v1.0.5 改了什么

### 手环端
1. `manifest.json`：1.0.5 / versionCode 6；features 加 `system.file / system.interconnect / system.storage / system.vibrator`；router 加 `pages/importer`。
2. `src/common/transfer.js`（新建）：协议常量、base64 编解码、`safeName` 防路径穿越、`parseFrame`、`createSession`（begin/chunk/end/abort/ping）、`mergeAlbum`。
3. `src/common/local-album.js`（新建）：`readIndex / writeIndex / scan / buildLocalPhotos / deleteLocal`，file 由外部注入，便于单测。
4. `src/pages/importer/importer.ux`（新建）：连接 interconnect、进度环、收帧落盘、写 index、震动、返回；**每 4 秒发 hello 心跳**。
5. `index.ux`：合并本地照片、`onShow` 重扫、底部改成「开始放映 + 传照片」、空态加传图入口。
6. `viewer.ux`：`onInit` 合并本地照片，翻页后按 `curSrc` 保持位置。

### 手机端（全新写，未复用旧工程代码）
1. `Proto / Frame`：协议常量与 JSON 帧序列化，字段与手环端逐字对齐。
2. `PhotoPrep`（1.1.4 起）：两遍解码 + `inSampleSize` 防 OOM，等比缩进 **424×900（2 倍屏）**，先保分辨率再退质量（`q=92→66`），单张 ≤560 KB。旧版是 212×520 / `q=88→46` / ≤260 KB，真机实测看不清二维码。
3. `Sender`：`getServiceApiLevel → getConnectedNodes → requestPermission → addListener → ping`；严格「发一片等一片 ack」，超时重发 3 次，`end` 后只认 `done`。
4. `MainActivity`：系统控件单页（选多图、压缩进度、发送进度、日志区、重连）。

## 关键设计决定（为什么这么做）

| 决定 | 原因 |
| --- | --- |
| 全部走 JSON 字符串 + base64，不用二进制帧 | interconnect 只保证「一条消息一帧」，字符串最稳；蓝牙带宽足够 |
| 分片 4 KB | 越小越不容易撞蓝牙 MTU 边界，实测 6 KB 偶发整帧丢失 |
| 先写 `.part` 再 `move` | 半截文件不会出现在 `list()` 结果里，相册永远只看到完整 JPEG |
| 手机严格等 ack | 手环落盘是异步的，连发会写出空洞；串行 + seq 校验最省心 |
| `hello` 每 4 秒心跳 | 手机 addListener 成功 ≠ 手环页面开着，必须由手环主动应答才能判断 |
| `done` 之前不算成功 | `move` 可能失败（同名占用等），只认最终回执 |

## 已验证

| 项目 | 结果 |
| --- | --- |
| 冒烟测试 | 155/155 通过 |
| rpk 内容 | 34 条目，`manifest.json` 1.0.5/6，`importer.jsc` 含 keepAlive/hello/pong/setInterval |
| APK dex | 166 个类，其中 126 个为小米互联 SDK；`MainActivity` 为 launcher |
| APK 签名 | v2 true / v3 true，`apksigner verify` 通过 |
| APK badging | `com.huanjian.sender` v1.0.0，minSdk 24，targetSdk 34 |

## 已知边界

- 手环固件需 ≥ 3.1.28（`system.interconnect` 才可用）。
- 单张上限 4 MB（手环端硬限制），正常 424×900 JPEG 60~300 KB（实测 04.jpg 424 宽 q92 = 58.7 KB）。
- 手环页面必须在前台，退到后台系统会断 interconnect。
- 手机端依赖「小米运动健康 / 小米穿戴」已连上手环；`<queries>` 已声明这两个包。

## 真机验收步骤

1. 手环装 `com.huanjian.album.release.1.0.5.rpk`（覆盖安装 v1.0.4 即可，签名相同）。
2. 手机装 `huanjian-sender-1.0.0.apk`。
3. 手环首页点「传照片」→ 应显示「已连接，等待手机发送」。
4. 手机打开「环间传图」→ 顶部显示「已连接 <手环名>」。
5. 手机选 1~3 张 → 「发送到手环」→ 手环进度环上涨，传完震动。
6. 手环「返回」→ 首页末尾出现新照片；点开能看、能翻页。
7. 不重装 rpk，再传一批确认可追加。

## 若真机不通，按这个顺序查

1. 手环 importer 页状态是否为「已连接」——不是则 interconnect 未起来，先查固件。
2. 手机日志区是否出现「手环传图页已就绪」——没有说明手环页没开或 addListener 失效。
3. 卡在「正在发送 x/y」不动 → 看是否 12 秒超时；超时通常是分片丢，调小 `CHUNK` 到 3 KB。
4. 手环回 `size-mismatch` → 手机端 base64 或字节切片有偏差，比对 `job.jpeg.length` 与手环收到的 `got`。
