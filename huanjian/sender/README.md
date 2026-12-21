# 环间传图 · 手机端（发送照片到手环）

配套手环端 \`com.huanjian.album\` v1.0.5 使用。

## 做什么

在手环上打开「环间相册 → 传照片」，手机打开本 App，选照片 → 点「发送到手环」。照片会被压到 212×520 以内的 JPEG，按 4 KB 分片经蓝牙写入手环 \`internal://app/album\`，手环端逐片 ack、整张 done 后才进相册。**不用重新装手环 rpk。**

## 构建

不需要 Gradle、不需要 Android Studio。依赖只有本机已有的 JDK 17 和 Android SDK build-tools。

\`\`\`powershell
cd C:\Users\dai\Documents\Codex\2026-12-18\1\work\huanjian-sender
powershell -ExecutionPolicy Bypass -File build.ps1
\`\`\`

产物：\`huanjian-sender-1.1.3.apk\`（约 49 KB，包名 \`com.huanjian.album\`，证书与手环 rpk 同指纹）。

脚本流程：\`aapt2 compile → aapt2 link → javac → d8 → 塞 classes.dex → zipalign → apksigner\`。

| 变量 | 值 |
| --- | --- |
| JDK | \`C:\\devtools\\jdk-17.0.21.1+2\` |
| build-tools | \`C:\\Android\\sdk\\build-tools\\34.0.0\` |
| android.jar | \`C:\\Android\\sdk\\platforms\\android-34\\android.jar\` |
| 小米互联库 | \`C:\\apkbuild\\xms-wearable-classes.jar\` |

签名密钥 \`sign/huanjian-album.p12\`（PKCS12，口令 \`huanjian2026\`，别名 \`huanjian\`），**由手环工程的
\`sign/private.pem\` + \`sign/certificate.pem\` 导出，两端必须是同一张证书**。小米穿戴互联会比对
手机 APK 与手环 rpk 的证书指纹，不一致就回 \`Status.RESULT_SIGNATURE_VERIFY_FAILED\`（-6）→
\`SignatureVerifyFailedException: fingerprint verify failed\`，\`isWearAppInstalled / checkPermissions /
requestPermission / addListener\` 会全部失败。删掉这个 p12 后 \`build.ps1\` 会自动从 PEM 重新生成；
换了手环证书就要删掉它重来，并升 versionCode。

> 注意：\`apksigner\` 不能直接吃工程里的 PKCS8 PEM（实测 \`InvalidKeySpecException: Not an RSA, EC,
> or DSA private key\`），所以固定走「PEM → openssl PKCS12 → apksigner」。

## 代码结构

\`\`\`
src/com/huanjian/sender/
├── Proto.java        协议常量（版本、上限、分片）
├── Frame.java        begin / chunk / end / ping 的 JSON 序列化
├── PhotoPrep.java    两遍解码 + 等比缩放 + JPEG 自适应压缩
├── Sender.java       找设备 → 申请权限 → 注册监听 → 串行发分片
└── MainActivity.java 单页 UI（系统控件，无 AppCompat）
\`\`\`

## 发送时序

\`\`\`
getServiceApiLevel
  → getConnectedNodes           选名字含 band/手环/watch 的节点
  → checkPermissions / requestPermission   DEVICE_MANAGER + NOTIFY
  → addListener(nodeId)          必须先注册，否则收不到 ack
  → ping                         手环回 pong 才确定传图页开着
  → 每张：begin → (chunk → 等 ack) × N → end → 等 done
\`\`\`

单张上限 4 MB（手环端硬限制）。实际 212×520 JPEG 只有 30~60 KB，8~16 片发完约 2~4 秒。

## 没有 Gradle 时怎么排错

| 报错 | 原因 |
| --- | --- |
| `fingerprint verify failed` | 手机 APK 与手环 rpk 证书指纹不同 → 用 `sign/huanjian-album.p12` 重签并装 1.1.3 |
| --- | --- |
| \`javac: 无效的标记\` | PowerShell 把数组参数拆坏了 → 用脚本里的 \`@argFile\` 写法 |
| \`MalformedInputException\` | 参数文件带 BOM → 用 \`UTF8Encoding($false)\` 写 |
| \`JAVA_HOME is not set\`（d8/apksigner） | 脚本已设 \`$env:JAVA_HOME\`；手动跑时要先设 |
| \`找不到符号 log(String)\` | 字段 \`logView\` 和同名方法冲突，改名 \`note\` |

## 真机验收

1. 手环停在「传照片」页；
2. 手机打开 App，顶部变绿显示「已连接 <手环名>」；
3. 日志区应出现「手环传图页已就绪」；
4. 选 1~3 张 → 「发送到手环」；
5. 手环进度环上涨，传完震动；手机显示「发完 N 张」；
6. 手环返回首页，末尾出现新照片。

没有出现第 3 条的「已就绪」→ 手环页没开或固件不支持 interconnect，先解决这个再发。

## 包名为什么必须和手环端一致

小米穿戴 SDK 的 `messageApi.sendMessage(nodeId, bytes)` 只有 nodeId，没有目标包名——
路由完全靠「**手机 App 包名 == 手环 rpk 包名**」。手环上没有同名应用，小米运动健康就回
`Status.RESULT_PACKAGE_NOT_INSTALLED`（-5），SDK 转成 `AppNotInstalledException("app not installed")`。

所以：APK 的 `AndroidManifest.xml` 里 `package="com.huanjian.album"` 必须和
`huanjian-album/src/manifest.json` 的 `package` 逐字相同。改任一端都要同步改另一端。

另外 `checkPermissions/requestPermission` 内部直接读 `apiClient.f`，绑定没完成就抛
`IllegalStateException("not bond")`。因此必须先 `registerServiceConnectionListener`，
等 `onServiceConnected` 之后再走权限流程。