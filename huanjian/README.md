# 环间相册 · Huanjian Album

小米手环 10（Xiaomi Vela JS 快应用）本地相册 + 手机端蓝牙传图工具，全部源码都在这里。

手环上装一个 `.rpk`，就是一个能离线看照片的相册：2 列缩略图网格 → 全屏看图（左右滑动翻页、拖动看被裁掉的画面、双指捏合 1~4 倍、双击 2.5 倍放大）→ 自动放映。想换照片不用重装 rpk，手机 App 选图直接蓝牙推进手环。

| 端 | 包名 | 版本 | 产物 |
| --- | --- | --- | --- |
| 手环 | `com.huanjian.album` | 1.0.16（versionCode 17） | `releases/com.huanjian.album.release.1.0.16.rpk` 175,574 B |
| 手机 | `com.huanjian.album` | 1.3.1（versionCode 32） | `releases/huanjian-sender-1.3.1-full.apk` 70,109 B |

> 两端包名必须逐字相同，证书必须同一张（指纹 `592012d53d7a76ca48c3ed8dd47458a81b3225593e5c494e1480e2b07ad9a812`），否则小米穿戴互联会回 `RESULT_PACKAGE_NOT_INSTALLED` 或 -6 `fingerprint verify failed`。

## 目录

```
album/      手环端 Vela JS 快应用源码（src / tools / preview / 设计文档）
sender/     手机端 Android 源码（无 Gradle，纯 build.ps1：aapt2→javac→d8→zipalign→apksigner）
releases/   现成可装的两端产物
```

## 装

手环：用手机端 App 的「在手环上打开相册」或小米运动健康里的安装入口装 `releases/*.rpk`。

手机：`adb install -r releases/huanjian-sender-1.3.1-full.apk`，或直接把 apk 拷到手机点安装。

## 从源码构建

### 手环端

```bash
cd album
npm install
node tools/smoke-test.mjs     # 页面逻辑冒烟测试
npm run release               # 出 dist/com.huanjian.album.release.<ver>.rpk
```

需要 Node.js ≥ 16；`tools/pack_album.py` 换内置照片时需要 Python 3 + Pillow。

### 手机端（Windows）

```powershell
cd sender
powershell -ExecutionPolicy Bypass -File build.ps1
```

需要 JDK 17、Android SDK build-tools 34.0.0、`platforms/android-34/android.jar`、小米互联库 `xms-wearable-classes.jar`，
以及签名用的 PKCS12（`sender/sign/huanjian-album.p12`，由手环工程的 `sign/private.pem` 导出，脚本检测不到会自动生成）。
仓库里**不放**私钥和 keystore，自己按 `sender/README.md` 从证书重建一份即可。

## 文档

- `album/README.md` —— 手环端功能、换照片流程、协议
- `album/DESIGN.md` —— 交互与视觉设计
- `sender/README.md` —— 手机端功能、构建、排错
- `sender/RESTORE-1.3.1.md` —— 1.3.1 完整版源码的还原与校验记录
- `album/STATUS.md`、`album/HANDOFF.md` —— 逐版本改动与真机验收记录

## 协议速览

手机 ↔ 手环走小米 `system.interconnect` 的消息通道，JSON 帧：

```
ping → pong                       确认手环传图页已开
begin {name,size,sha} → ack        开一张
chunk {seq,base64} → ack × N       4 KB 分片
end → done {path}                  落盘并进相册索引
```

照片在手环侧解码为 212×520 内的 JPEG；手机端可选「色 212 / 表盘取景」与「自定义框选」，带裁切框、旋转、双模式切片。

## 版本与校验

| 产物 | SHA-256 |
| --- | --- |
| `huanjian-sender-1.3.1-full.apk` | `D11FFADF09A57AA54EAC1C5006E6900D37B744916DAB43F2F4CE1EC015C76216` |

1.3.1 完整版手机端与官方 1.3.1 APK 的 `AndroidManifest.xml` / `resources.arsc` / 图标逐字节一致，
12/12 类业务方法签名一致，dex 总指令差 -25（0.12%），详见 `sender/RESTORE-1.3.1.md`。
