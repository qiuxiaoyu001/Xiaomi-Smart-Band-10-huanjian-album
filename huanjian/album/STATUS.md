# 环间相册 · 当前进度与交接（STATUS）

> 更新时间：2026-12-18 · 手环端 **v1.0.11**（versionCode 12）· 手机端 **v1.1.6**（versionCode 8）· 状态：排序 ✅ / 删除 ✅ / 画质 ✅；1.1.5 的 424 宽触发手环解码 stride 错位（块状马赛克 + 顶底彩带），1.1.6 已把宽度锁回 212 并加 Y 平面锐化，待真机复测

## 一句话现状

手环端 `com.huanjian.album` 现在支持**手机通过蓝牙直接推照片进来**：手环打开「传照片」页 → 手机 App 选图 → 照片落到 `internal://app/album` → 回首页立刻出现在网格里，**不用重新装 rpk**。内置的 6 张示例照片仍在，本地照片追加在后面。

## 当前可交付物

| 文件 | 说明 |
| --- | --- |
| `outputs/com.huanjian.album.release.1.0.11.rpk` | 手环端安装包（175,392 B，versionCode 12，34 条目，SHA-256 `65547F2A4CD302B0A1DBA0753DF9502FFF165FE9DECF70086B17E7CA7BD51683`） |
| `outputs/huanjian-sender-1.1.6.apk` | 手机端发图 App（53,725 B，versionCode 8，212 宽 + Y 平面锐化，SHA-256 `F87426D3F7F2703C565115F2EEC37B418574C37B2EA01B535D43D9CE2C1E9F5B`） |
| `outputs/huanjian-sender-1.1.5.apk` | 上一版（53,725 B，versionCode 7，**424 宽，块状马赛克，仅对照用**，v2+v3 签名，包名 `com.huanjian.album`，证书 `592012d5…` 与 rpk 同指纹，SHA-256 `7DB136CC429C85BB99D55256777FB24BA60C22B02615E133851D2738F3EE010F`） |
| `outputs/huanjian-sender-1.1.4.apk` | 更早版本（49,629 B，versionCode 6），4:4:4 品红偏色，仅回滚用 |
| `outputs/com.huanjian.album.release.1.0.10.rpk` | 上一版（174,718 B，versionCode 11），回滚用 |
| `src/common/transfer.js` | 协议编解码 + 分片会话（纯函数，可单测） |
| `src/common/local-album.js` | 本地目录扫描 / index.json 读写 / 合并清单 |
| `src/pages/importer/importer.ux` | 手环端「手机传照片」页：收帧、落盘、进度环、心跳 |
| `tools/smoke-test.mjs` | 冒烟测试，**183 项断言**，`node tools/smoke-test.mjs` |

## 1.1.6：宽度锁回 212（本轮）

真机（1.1.5 / 424 宽）结果：旧的四条横向细条纹没了，但换成**块状马赛克 + 顶部青带 + 底部绿带**，
品红底还在。说明 1.1.5 的 4:2:0 编码本身生效了，问题是**手环解码 424 宽时色度平面 stride 按 212 分配**：
每行差 212 像素 → 每个 16×16 MCU 整块错位 → 块状马赛克；首末行溢出到相邻平面 → 顶/底彩带。

结论：**输出宽度必须等于屏宽 212**，和内置那 6 张完全同尺寸。

| 项 | 1.1.5 | 1.1.6 |
| --- | --- | --- |
| MAX_W / MAX_H | 424 / 900 | **212 / 520** |
| 单张上限 | 560 KB | **300 KB** |
| 出图流程 | 3 档降尺寸循环 | **只出一次**（212 已是最小可用宽度） |
| 清晰度 | 靠 2 倍像素（显示时又被缩回一半，白给） | **逐级减半再收到 212**（盒式平均，不碎字）+ **Y 平面 3×3 unsharp**（色度一个字节不动） |
| 4:2:0 自检 | 有 | 保留（is420() 不过就换 Skia q88） |
| 白底 / sRGB | 有 | 保留 |
| 版本 | vc 7 | **vc 8** |
| 日志 | `第 N 张编码 420:…` | `第 N 张编码 212x520 420:3comp Y2x2 Cb1x1 Cr1x1 jfif …KB src=sRGB`（尺寸直接进日志） |
| SHA-256 | 7DB136CC… | **F87426D3F7F2703C565115F2EEC37B418574C37B2EA01B535D43D9CE2C1E9F5B** |

**为什么 424 是白给**：屏只有 212 宽，424 显示时必然缩回 0.5，屏上像素一个都没多，只多了一份解码风险。

**清晰度从哪来**：q92 不降档 + Y 平面锐化。锐化只碰亮度平面，色度不动，所以不会在字边拉出彩边；
平坦白区实测原样 255（不产生光晕），与 Java 逻辑逐位对齐的 JS 复算已验证。

**若 212 还偏色**：说明手环解码器连标准 4:2:0 三通道都不认，下一步直接出**灰度 JPEG**（只写 1 个分量 SOF0），
没有色度通道就无从偏色。这条是兜底，先验 212。

---

## 品红偏色（手机端 1.1.5 / versionCode 7）

真机现象（1.1.4）：分辨率够了（用户原话「倒是好像清楚了点」），但传进来的文档照**整张品红底、
白纸发粉、黑字发绿、还带横向彩色条纹**。内置的 6 张示例图颜色完全正常。

| # | 缺陷 | 根因 | 修法 |
| --- | --- | --- | --- |
| 21 | 手机传来的图整张品红偏色 + 横向绿条 | 截图里三件事同时成立：**白纸发粉、黑字发绿、横向彩条**。这恰好就是「解码器把亮度平面 Y 当成色度 Cb/Cr 在用」的数学结果 —— 白纸 Y=255 代进 BT.601 得 RGB(255,122,255)（品红），黑字 Y=0 得 (0,134,0)（绿），色度块每错一行就多一条横条。会出现这种情况只有一个前提：**手机压出来的 JPEG，色度采样结构与手环解码器的假设不一致**。我把显示正常的 6 张内置图逐个读了 SOF 段：全部是 3 分量 + `Y2x2 / Cb1x1 / Cr1x1`（标准 4:2:0 + JFIF）。1.1.4 把质量 88→92 之后，编码器换到了与内置图不同构的档位，手环照 4:2:0 去读就崩 | **不再让编码器自己决定采样**：自己 ARGB→NV21（2×2 平均取一个色度样本），再走 `YuvImage.compressToJpeg`（libjpeg，采样固定 h2v2、只写 JFIF、不写 ICC/APP14）。出图后 `is420()` **逐字节自检** SOF 采样因子，对不上就整张换 Skia q88（1.1.3 验证过颜色正常的档位）重编，绝不把非 4:2:0 发出去 |
| 22 | 透明区/白纸可能发黑、宽色域 HEIC 可能串色 | 1.1.4 删掉了 `c.drawColor(0xff000000)`；JPEG 不支持 alpha，透明区会按预乘黑合成。HEIC 常带 Display-P3 / 10bit | Canvas 先 `drawColor(Color.WHITE)` 铺白；解码 `inPreferredColorSpace = sRGB`、目标位图 `setColorSpace(sRGB)` |
| 23 | 4:2:0 色度块可能踩边 | 输出宽高取任意值，奇宽/奇高时色度平面最后一块只有半个样本 | 宽高一律 `even()` 取偶数（且 ≥2） |

**日志区自证**：每次压缩会打一行 `第 N 张编码 420:3comp Y2x2 Cb1x1 Cr1x1 jfif 58KB src=sRGB`。
开头是 `420` 才对；出现 `4:4:4!` 说明兜底也失败了，把那一行发回来即可定位。

**已有的偏色图不会自己好**：手环上存的那张是 1.1.4 编出来的坏 JPEG，必须删掉重传一次。

## 排序反了 / 画质糊（1.0.11 / versionCode 12 + 手机端 1.1.4）

1.0.10 真机复测结论：**点第 N 张 = 看第 N 张 ✅、删除 ✅**（第 7 张就是它自己，删除按钮可用）。同时暴露两个新问题：

| # | 缺陷 | 根因 | 修法 |
| --- | --- | --- | --- |
| 19 | 传得越晚排得越靠后 | `buildLocalPhotos` 用 `String(b.name).localeCompare(String(a.name))` **只按全名倒序**；手机端文件名前缀是 `毫秒 % 1e8` 的 36 进制（27.8 小时回绕一次），名字大 ≠ 时间新 | 改按 `index.json` 的 `t` 倒序（1.0.9 起 importer 每张都写 `t: Date.now()`）；没有 `t` 的老图退用 `file.list` 的 mtime；两样都没有才排到最后按名字兜底。**绝不从取模文件名反推时间**（±13.9 h 不确定，会把老图顶到新图前面） |
| 20 | 传进来的图糊得看不清（二维码/文字全花） | `PhotoPrep`：`MAX_W=212 / MAX_H=520` 正好等于手环屏宽，再叠 `q=88..46` 循环压到 `≤260KB`；采样条件写成 `sw/(s*2)>=MAX_W && sh/(s*2)>=MAX_H`（长图会被采过头，解出来比目标还小再放大） | 手环端：`baseScale()` 不再写死 1，适配态按 `min(212/w, 520/h)` 等比缩（否则 424 宽的新图会左右各裁 106 px）。手机端：`MAX_W=424 / MAX_H=900`（2 倍屏）、质量 `92→66` 先保分辨率再退质量、单张上限 560KB；采样改按 `need` 算；`Proto.MAX_SIDE` 520→900；文件名前缀改完整毫秒 36 进制（不回绕） |

**为什么必须给 2 倍像素**：手环屏 212 px 宽，1.1.3 的源图也只有 212 px，等于「1 源像素对 1 屏像素」，任何有损 JPEG 都在这个尺度上直接吃掉笔画。给 424 px 后是「2 源像素对 1 屏像素」，缩一半显示，二维码的方块边缘、小字笔画才有落点。实测同一张 04.jpg：212 宽 q92 = 24.5 KB，424 宽 q92 = 58.7 KB —— 体积翻一倍多，但仍在 560KB 上限内，逐片 ack 也就多十几片。

**旧照片怎么办**：1.1.4 之前的图片已经是 212 宽压过的，**不会自动变清晰**；要看清楚只能重传一次。1.0.11 装好后新传的才是 424 宽。

## 点开乱图 / 不能删除（1.0.10 / versionCode 11）

真机现象（1.0.9）：首页 7 张正常、第 7 格缩略图正确，但**点第 7 格进去显示的是第 1 张**；且查看页没有删除入口。

| # | 缺陷 | 根因 | 修法 |
| --- | --- | --- | --- |
| 12 | 点第 7 张永远显示第 1 张 | 查看页 `onInit` 先用 6 张内置 `applyAlbum(photos, true)`，`start=6` 越界被夹成 0 并**立刻** `loadPhoto(0)`；等 index/scan 异步并进第 7 张时，代码只做了「当前 src 还在清单里就跟着走」，curSrc 是 01.jpg，于是停在第 1 张 | `applyAlbum` 把越界 start 存进 `_pendingStart`；`reloadLocal` 合并完成后按 `_pendingStart` 真正跳到第 7 张，然后清空 |
| 13 | 只有内置 6 张「点哪张看哪张」 | 内置图在首帧就在数组里，start 不越界 | 同 #12，本地图到齐后补跳，编号/标题/缩放一起刷新 |
| 14 | 没有删除功能 | 查看页从来没有删除入口，`deleteLocal` 也没有页面调用方 | 底部加第 4 个按钮：本地照片两次点确认删除；内置照片显示灰色「内置」并提示不可删 |
| 15 | `deleteLocal` 只按 `albumDir()` 拼路径 | 照片可能在 `internal://files` / `cache` 根上，拼错根就永远删不掉 | 依次试 `preferUri`（条目自带 src）→ 各候选根；删成功再改写 index.json |
| 16 | 删完会越界/空清单 | 删最后一张后 curIdx 可能等于 length | 删后夹回 `length-1`；删到 0 张直接 `router.back()` |
| 17 | 二次确认可能跨图生效 | 确认态没有跟图走 | `loadPhoto` 里清确认态 + 清定时器；3 s 不点自动取消 |
| 18 | 长文件名标题溢出 | 传输名带 `1jwv8m_1_IMG_...HEIC.jpg` 很长 | 标题超过 22 字符截断加省略号 |

## no-session 三重根因（1.0.6 / 1.0.7 + 1.1.2 / 1.1.3）

真机现象：手机端显示「手环没应答」但顶部仍「正在发送 1/1」；手环端显示「接收失败：no-session」「本次已收 0 张」。
**不是签名、不是权限、不是包名**（这三层早就通过），是下面三条独立缺陷叠加：

| # | 缺陷 | 表现 | 修法 |
| --- | --- | --- | --- |
| 1 | 手机端 `Frame.parse` 不解 `{data:"..."}` 包装层 | 手环回执 hello/ready/ack 全被当垃圾丢掉 → 手机永远等不到回执 | `Frame.parse` 最多剥 4 层，剥到有 `k` 为止 |
| 2 | 手机发完 begin 立刻灌 chunk，不等 ready | 手环还在建目录/删半截文件，第一片就到了 → 会话被判死 | `Sender.waitReady()` 阻塞等 ready；begin 还会重推 3 次 |
| 3 | 蓝牙丢 ack 后手机重发同一 seq，手环直接 `bad-seq` | 重发一次就变 no-session，与截图完全吻合 | `transfer.js` 对 `seq < cur.seq` 幂等补 ack，用 `acked[seq]` 回真值 |

1.0.7 / 1.1.3 追加的加固：

- `ensureDir(file, cb)`：`internal://app/album` 不存在时先 `mkdir`，删半截文件、写第一片都在目录建好之后；`mkdir` 回调不来时 300ms 强行放行。
- `begin` 顺序固定为「建目录 → 删 `.part` → 回 `ready`」，手机等到 ready 才发第一片。
- `chunk` 加 `ready` 门闩与 `wseq` 写盘锁：ready 前或写盘中的分片静默丢弃（不回 err，err 会把会话打死），等手机超时重发；`seq < cur.seq` 的幂等补 ack 只对已落盘片生效。
- `end` 抢跑（比最后一片先到）挂起，写完自动收尾，不再 `busy`/`not-ready` 判死。
- 手环 `importer` 的 `need` 帧限流 1.5 s，避免连喊把手机的重发也打断。
- 手机端任何 `err` 都触发整张重传一次；`ackedSeq` 只前进不回退，迟到旧 ack 不会抹掉已确认进度。
- 手环 `say()` 发对象（`data: o`），失败退化字符串；`keepAlive` 在 `onInit` 无条件启动，`onopen` 不触发也能回 hello。
- `transfer.js` 首片 `position:0, append:false`、后续只给 `append:true`（Vela 上两者互斥）；`slice` 用 `byteOffset` 切，避免 subarray 截错。
- `session` 先建好再挂 `onmessage`，第一帧不会落在空档里。

## write-throw 根因（1.0.8 / versionCode 9）

真机现象：手机端 `手环端已就绪` 正常刷、`回执 20` 在涨，但手环端第一片就 `接收失败：write-throw`、`0%`、`发完 0 张`。
`write-throw` 是 `file.writeArrayBuffer(opt)` 的**同步抛异常**（不是 fail 回调），所以问题在入参或路径，不在协议。

| # | 缺陷 | 修法 |
| --- | --- | --- |
| 1 | 首片同时给 `position:0` 和 `append:false`，Vela 上两者语义互斥，同步抛 | 整份写盘时只给 `position:0`，**任何情况都不用 append** |
| 2 | 写的是 `internal://app/album/xxx.part` 子目录；`mkdir` 的 `recursive` 在部分固件不支持，目录建不出来 → 写入必炸 | 不再建子目录，照片直接落在可写根（`internal://app`，失败再退 `internal://files` / `internal://cache`） |
| 3 | 逐片写盘：失败点前移到第 0 片，整条链全断，且每次重传都要重炸一遍 | 分片只进内存（整份 JPEG ≤ 4 MB），**end 时一次整份写盘** |
| 4 | 报错只有一句 `write-throw`，看不出哪一步 | `err.code` 带退化路径与异常原文，手环页面显示「写盘被拒（原因）」 || 5 | 每张照片都重探一遍根目录，探针要串 3 个根 × 多套入参，手机 4 s 等不到 ready 就当丢帧 | 探针成功一次就缓存（`dirOk`），后续 begin 直接回 ready；写盘失败才作废重探 |
| 6 | 部分固件把二进制入参字段叫 `data` 而不是 `buffer`，只试 buffer 会四路全灭 | `writeRaw` 追加 `{uri,data,position}` 与 `{uri,data}` 两套变体 |
| 7 | `file.move` 回调根本不回来时没有 done，手机白等到 12 s 超时 | `move` 加 2 s 兜底，超时改用正式文件名重写一遍再回 done |
| 8 | `new Uint8Array(size)` 在内存紧时抛异常会打断 begin | 明确回 `no-body:原因`，手环页显示「内存不足（原因）」 |
| 9 | 真机实证：照片落盘成功（100%、done、回执 16），但首页“相册共 6 张”不变——file.list 在 internal://app 上回空 | 相册清单改以 index.json 为准：list 有的并进来，list 漏了的按 index 的 key 补出来 |
| 10 | list 只回 uri 不带 name，条目全被丢掉 | entryName 从 uri 尾部取文件名；兼容 fileList / files / list 三种回调结构 |
| 11 | index.json 写不进去时页面无声无息 | writeIndex 多根退化 + 成功根钉死 dirBase；失败在页面 diag 里明写 index-write-fail |

新增的 `writeRaw(f, uri, buf, at, cb, ms)`：按「position+ArrayBuffer → 纯 ArrayBuffer → position+Uint8Array → 纯 Uint8Array → append」逐级退化，每级 900 ms 超时，回调只认第一次。
`ensureDir` 改成**探针式**：写 1 字节到候选根，成功才把 `dirBase` 定在那儿，失败换下一个根；探针成功即回 `ready`，手机才开始灌分片。
`finish` 里 `move` 失败也不再判死，退化成「用正式文件名再写一遍」。

## 版本关键改动

- **v1.0.1**：去掉 `swiper`（Vela 不支持 transform/transition），手写手势引擎逐帧改 `left/top/width/height`。
- **v1.0.2**：6px 死区 + 0.85 阻尼；`onBackPress()` 拦截系统右滑防误退出；越界 40px 回弹。
- **v1.0.3**：把系统右滑当成「上一张」，暴露「不回正」问题。
- **v1.0.4**：手势序号去重 + 右滑意图 + `touchcancel` 复位 + 120ms 看门狗，修掉「要点一下才回正 / 向右划出现半幅图」。
- **v1.0.5（当前）**：
  1. `manifest.json` 增加 `system.file / system.interconnect / system.storage / system.vibrator`，路由增加 `pages/importer`；
  2. 新增手机→手环传输协议（begin/chunk/end，逐片 ack，落盘后 done）；
  3. 先写 `<name>.part`，字节数校验通过才 `file.move` 成正式 JPEG，半截文件永远进不了相册；
  4. 首页 `onShow` 重扫本地目录，传完返回即可看到新照片；查看页按 `curSrc` 保持当前张；
  5. 手环端每 4 秒发一次 `hello` 心跳，手机据此判断「传图页是否开着」并给出可读提示。

## 手机端 1.1.0：为什么包名必须叫 `com.huanjian.album`

真机上手机端日志循环两条：

```
小米运动健康 / 小米穿戴 未安装或未运行：java.lang.IllegalStateException: not bond
requestPermission 失败：app not installed
```

两条都是 SDK 内部决定的，跟权限弹窗无关：

1. **`not bond`** —— `com.xiaomi.xms.wearable.n.a()` 里判断 `apiClient.f == null` 就
   `throw new IllegalStateException("not bond")`。`f` 要等 `ServiceConnection.onServiceConnected`
   才有值。也就是说：**绑定是异步的，绑定完成前调 `checkPermissions` / `requestPermission`
   必然抛这个异常**。1.0.0 一上来就 `getServiceApiLevel()` 抢跑，正好撞上。
2. **`app not installed`** —— `ExceptionUtil.convertStatusToException` 把
   `Status.RESULT_PACKAGE_NOT_INSTALLED`（code = -5）转成 `AppNotInstalledException("app not installed")`。
   小米穿戴按「**手机 App 包名 == 手环 rpk 包名**」路由互联消息；手环上没有同名 rpk
   就直接回 -5。旧工程（`com.huanliao.chat`）两端同名才跑得通，这就是最硬的实证。

1.1.0 的改法（包名/时序部分，仍然有效）：

| 项 | 1.0.0 | 1.1.0 |
| --- | --- | --- |
| 手机 APK 包名 | `com.huanjian.sender` | **`com.huanjian.album`**（与 rpk 一致） |
| 绑定时机 | 直接调 `getServiceApiLevel()` | 先 `registerServiceConnectionListener`，`onServiceConnected` 后再往下走 |
| 权限失败 | 停住，只报错 | 记日志后**照样 `addListener`**，靠手环的 `hello` 判定通道 |
| `checkPermissions` | 只看 `r[0]` | 数组长度与 `PERMS` 对齐，全部为 true 才算有权限 |
| 多设备 | 只取 `nodes[0]` | 每个 nodeId 依次试，失败换下一台 |
| 重连连点 | 每次新建流程，日志刷屏 | `AtomicBoolean connecting` 门闩 + 按钮 1.2 s 禁用 |
| 手环应用检查 | 无 | `isWearAppInstalled("com.huanjian.album")`，没装直接提示 |

> 装 1.1.0 之前先把旧的 `com.huanjian.sender` 卸掉，否则手机上会有两个「环间传图」。

## 手机端 1.1.1：签名指纹必须与 rpk 一致（-6 根因）

1.1.0 真机最后一关卡在：

```
查权限失败：SignatureVerifyFailedException: fingerprint verify failed
requestPermission 失败：SignatureVerifyFailedException: fingerprint verify failed
addListener 失败：SignatureVerifyFailedException: fingerprint verify failed
查手环应用失败：权限被拒（在手机端授权弹窗里点允许）
```

`fingerprint verify failed` 是 `Status.RESULT_SIGNATURE_VERIFY_FAILED`（code = **-6**）经
`ExceptionUtil.convertStatusToException` 转出来的，与权限弹窗无关。小米穿戴互联要求
**手机 APK 与手环 rpk 用同一张证书签名**，比对的是证书指纹。1.1.0 用的是工程里现生成的
`huanjian.keystore`（自签，SHA-256 `ba57c8d2…`），和 rpk 的证书完全是两套，所以每一条
需要跨端校验的调用（`isWearAppInstalled` / `checkPermissions` / `requestPermission` /
`addListener`）全部被打回。日志里那句「权限被拒」只是 `isWearAppInstalled` 失败后的兜底文案，具有误导性。

**手环端一行 JS 都没改**：rpk 本来就是用 `sign/certificate.pem` 签的，问题在手机端。

| 项 | 值 |
| --- | --- |
| rpk 证书主体 | `O=Huanjian, CN=HuanjianAlbum` |
| rpk 证书 SHA-256 | `592012d53d7a76ca48c3ed8dd47458a81b3225593e5c494e1480e2b07ad9a812` |
| rpk 证书 SHA-1 | `fe283d797699e98d0c1b89de6d15e68114c005cb` |
| 1.1.0 APK 证书 SHA-256 | `ba57c8d2f555617871dac757e70251462edf12f8e9d6827c1300d97ba6d651e3`（错） |
| 1.1.1 APK 证书 SHA-256 | `592012d53d7a76ca48c3ed8dd47458a81b3225593e5c494e1480e2b07ad9a812`（与 rpk 相同） |

1.1.1 的做法（`build.ps1` 第 6 步）：

1. 从 `huanjian-album/sign/private.pem` + `sign/certificate.pem` 用 openssl 导出一份 PKCS12
   `work/huanjian-sender/sign/huanjian-album.p12`（口令 `huanjian2026`，别名 `huanjian`）；
   `apksigner` 不能直接吃项目里那份 PKCS8 PEM（`InvalidKeySpecException: Not an RSA, EC, or DSA private key`），
   PKCS12 是唯一稳的路子；
2. `apksigner sign --ks sign/huanjian-album.p12` 出 1.1.1；
3. 脚本末尾自动比对 `apksigner verify --print-certs` 的 SHA-256 与上面那串，不等就直接 throw，
   防止再出一个指纹不对的包。

版本同时跳到 **1.1.1 / versionCode 3**：签名换了，同 versionCode 无法覆盖安装。

### 装 1.1.1 的顺序（签名变了，必须卸载重装）

1. 手环上确认 rpk 是 `outputs/com.huanjian.album.release.1.0.5.rpk`（已装就不用动）。
2. **手机先卸载** `com.huanjian.album`（签名不同，`install -r` 会报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`）。
3. 装 `outputs/huanjian-sender-1.1.1.apk`。
4. 手环打开「环间相册 → 手机传照片」，停在那一页。
5. 手机开 App，日志应该是「手环服务已绑定 → 找到设备 → 手环端已就绪」。

同样的 `fingerprint verify failed` 若再次出现，只有一个可能：装的还是旧包。用
`apksigner verify --print-certs <apk>` 确认手机里那个 APK 的 SHA-256 是 `592012d5…`。

### 装 1.1.0 的顺序（照这个来，一步都别省）

1. **手环先装 rpk**：`outputs/com.huanjian.album.release.1.0.5.rpk`（包名 `com.huanjian.album`）。
   用 AIoT-IDE 调试通道 / 表盘自定义工具 / Astrobox 装上，手环「应用管理」里要能看见「环间相册」。
2. **手机卸载旧包**：`adb -s <序列号> uninstall com.huanjian.sender`（或长按图标卸载）。
   新 APK 包名换成 `com.huanjian.album`，如果手机里还留着同名旧应用会报 `INSTALL_FAILED_ALREADY_EXISTS`。
3. **手机装新包**：`adb -s <序列号> install -r outputs/huanjian-sender-1.1.0.apk`。
4. **手环开页面**：手环上打开「环间相册 → 手机传照片」，停在那个页面不要退。
5. **手机开 App**：顶部应依次出现「正在启动手环服务 → 手环服务已绑定 → 找到设备 → 已连接」，
   日志末尾应该是「手环端已就绪」。这时候再选图点发送。

如果第 5 步还停在「正在申请权限」，看日志里是哪一条：

| 日志 | 含义 | 处理 |
| --- | --- | --- |
| `手环没装 com.huanjian.album` | rpk 没装或包装错 | 回第 1 步重装 1.0.5 |
| `requestPermission 失败：权限被拒` | 手机侧没点允许 | 重连时留意系统弹窗；也可在小米运动健康里给「环间传图」授权 |
| `getConnectedNodes 失败 / 设备列表为空` | 小米运动健康没在跑，或手环没连 | 先打开小米运动健康确认手环在线 |
| 一直「正在启动手环服务」 | 没绑上 `XMS_WEARABLE_SERVICE`（`com.mi.health` / `com.xiaomi.wearable` 都没起） | 用「重新连接」；把小米运动健康切到前台再回来 |

## 传输协议（两端必须一致）

```
手机 → 手环
{v:1,k:'begin',name:'a.jpg',size:123456,total:30,w:212,h:377,title:'樱花',id:'s1'}
{v:1,k:'chunk',seq:0,data:'<base64>'}          // 4 KB 一片
{v:1,k:'end'}                                   // 或 {v:1,k:'abort'}
{v:1,k:'ping'}                                  // 探活

手环 → 手机
{v:1,k:'hello',st:'ready'}   连接建立 / 每 4 秒心跳
{v:1,k:'ready',name,seq:-1}  begin 被接受
{v:1,k:'ack',seq:n}          第 n 片已落盘
{v:1,k:'done',name,bytes}    正式文件已 rename 完成
{v:1,k:'err',code:'...'}     bad-name / bad-size / bad-seq / overflow / size-mismatch …
{v:1,k:'pong'}               应答 ping
```

约定：手机**必须**等 `ack` 再发下一片（严格串行），超时重发同一 `seq` 是安全的；`done` 之前不认为成功。

## 存储布局

| 路径 | 内容 |
| --- | --- |
| `internal://app/album/*.jpg` | 手机传来的正式照片 |
| `internal://app/album/*.jpg.part` | 传输中的半截文件（扫描时忽略） |
| `internal://app/album/index.json` | `{文件名: {title,w,h,t}}` 元数据 |

## 已验证

| 项目 | 结果 |
| --- | --- |
| 冒烟测试 | **155/155 通过** |
| 新增覆盖 | base64 全值往返/补位、路径穿越归一、乱序与溢出拒绝、大小不符不生成正式文件、abort 清半截、同名重传覆盖 .part、首页合并本地照片、importer 全链路接线 |
| Release 构建 | `aiot-toolkit 2.0.5` + `@aiot-toolkit/jsc` 成功 |
| 包内容 | 34 条目；`manifest.json` = 1.0.5 / 6；`importer.jsc` 14 KB，含 keepAlive/hello/pong/setInterval |
| APK | `aapt2 → javac → d8 → zipalign → apksigner`，dex 76 KB，含 126 个小米互联 SDK 类 |
| APK 签名 | v1.1.1：v2 = true，v3 = true，`apksigner verify` 通过，证书 SHA-256 = `592012d5…`（与 rpk 一致） |

## 重建命令

```powershell
# 手环端
cd C:\Users\dai\Documents\Codex\2026-12-18\1\work\huanjian-album
node tools/smoke-test.mjs
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
$env:npm_config_logs_dir = Join-Path (Get-Location) '.npm-logs'
npm run release

# 手机端（无需 Gradle）
cd ..\huanjian-sender
powershell -ExecutionPolicy Bypass -File build.ps1
```

## 真机验收

1. 手环：首页点「传照片」进 importer，显示「已连接，等待手机发送」；若一直「正在建立连接」说明固件低于 3.1.28。
2. 手机：装 `huanjian-sender-1.1.1.apk`（包名与证书都已对齐 rpk），打开 → 顶部应显示「已连接 <手环名>」。
3. 手机点「选照片」选 1~3 张 → 显示「已就绪 N 张」。
4. 手机点「发送到手环」→ 手环进度环上涨，传完震动 60ms，显示「已收到 xxx.jpg」。
5. 手环点「返回」→ 首页网格末尾出现新照片，缩略图可点开查看。
6. **不重装 rpk**，重复 3~5 再传一批，确认可持续追加。

## 常见问题定位

| 现象 | 原因 / 处理 |
| --- | --- |
| 手机显示「手环未连接」 | 小米运动健康里没连上；先连手环再回 App 点「重连」 |
| 手机显示「权限被拒绝」 | 首次会弹窗，拒绝后需在系统设置里给「环间传图」手环权限 |
| 手环无反应，手机 12 秒超时 | 手环没打开「传照片」页（importer 未 onopen），先在手环上进该页 |
| 传到一半失败 `bad-seq` | 蓝牙丢帧后手机重发时序错乱；App 会自动中止本张，重发即可，`.part` 会被下一次 begin 清掉 |
| 首页看不到新图 | `onShow` 只在从 importer 返回时重扫；彻底退出再进也会重扫 |
