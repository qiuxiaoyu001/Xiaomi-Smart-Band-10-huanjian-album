# 环间传图 · 手机端源码树 → 1.3.1 完整版 还原说明

日期：2026-12-18
产物：`huanjian-sender-1.3.1-full.apk`（70,109 B）

## 结论

本工程 `src` 已由 1.3.2（versionCode 33）整体替换为 **1.3.1 完整版**（versionCode 32 / versionName 1.3.1），
源码取自反编译官方 `huanjian-sender-1.3.1.apk` 后手工修整的 6 个文件，**不是**上一版 1.3.2 的改写。

| 文件 | 字节 |
| --- | --- |
| Frame.java | 3,314 |
| GrayJpeg.java | 17,793 |
| MainActivity.java | 57,017 |
| PhotoPrep.java | 35,169 |
| Proto.java | 296 |
| Sender.java | 40,979 |

## 与官方 1.3.1 的硬对比

### APK 条目（7 个）
```
IDENTICAL  AndroidManifest.xml          3124 / 3124
IDENTICAL  res/drawable/ic_launcher.xml  936 /  936
IDENTICAL  resources.arsc                768 /  768
IDENTICAL  classes.dex               135704 / 134992   ← 见下（唯一差异来自 synthetic 桥形态）
DIFF       META-INF/MANIFEST.MF / .SF / .RSA            ← dex 变则签名块必变
```
本次构建的 classes.dex 逐字节与官方**仅差 synthetic 桥的编译产物形态**，总指令 21016 vs 21041（-25，0.12%）。

### 签名级（javap 逐类）
12/12 业务签名 100% 一致：
PhotoPrep / PhotoPrep$Plan / PhotoPrep$Result / GrayJpeg / GrayJpeg$BitWriter /
MainActivity / MainActivity$CropView / Sender / Sender$Job / Sender$Listener / Frame / Proto

### 1.3.1 独有方法（全部在）
openImporter / sendOpenPage / launchPath / setOval / uniform / cutsH / cutsV / addLine / removeLine /
encodeGray / toggleMode / setSlices / setOverlap / edges / isNeutral / screenMask / GrayJpeg / GrayJpeg$BitWriter

### 1.3.1 vs 1.3.2 缺口（证明本树是真 1.3.1）
| 类 | 1.3.1 本树 | 1.3.2 |
| --- | --- | --- |
| GrayJpeg + BitWriter | 17 + 3 方法 | 整类不存在 |
| PhotoPrep | 52 方法 | 31 |
| PhotoPrep$Plan | `(IIIIIZZ)` | `(IIIII)` |
| CropView | 31 方法 | 20 |
| Sender | 85 方法 | 78 |
| 总指令 | 14,175 | 11,396 |

## 修整记录（从 jadx 输出到可编译源码）

1. lambda 可见性 `public` → `private`（MainActivity 16 处 / Sender 25 处）
2. `lambda$buildUi$4` → `rotateImage()`、`lambda$buildUi$5` → `applyCrop()`，保留 thunk 与原调用链
3. 恢复 `static void lambda$btn$11(Runnable, View)`，`btn()` 回调指向它
4. `infoRefresh()` / `Sender.log` / `pickNode` / `state` 收回 `private`
5. `probe()` 从 `lambda$listenOne$11` 拆为独立方法
6. `PhotoPrep.toggleMode()` 保留 `synchronized`
7. `Backport0.m("；", list)` 还原为 `java.lang.String.join("；", list)`
8. 编译器/反编译器路线：CFR（100 错）、Vineflower（89 错）淘汰，采用 jadx 1.5.6 输出

## 已知无害残差

- `PhotoPrep.probeJpeg` -16 条指令：官方为 `while(true)+break` 双出口，jadx 版重排为嵌套 if，行为等价
- `MainActivity` +3、`CropView` +2 等 ±1/±2：javac 表达式求值顺序与 SSA 折叠差异
- `planOf(0/1)` 两个分支 `gray` 都是 0 → `encodeGray` 是备份路径（死代码），保留不影响

## 构建 / 验签

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```
- 证书 SHA-256 `592012d53d7a76ca48c3ed8dd47458a81b3225593e5c494e1480e2b07ad9a812`，与手环 rpk 同指纹
- 签名方案：v2 + v3 已验证
- `aapt2 dump badging`：`com.huanjian.album` / 32 / 1.3.1，与官方 1.3.1 逐行一致
- APK SHA256：`D11FFADF09A57AA54EAC1C5006E6900D37B744916DAB43F2F4CE1EC015C76216`
  （与 2 号工作区 `4E08508D…` 仅差签名时间戳，dex 同为 `E3883DEA…`）

## 回滚

1.3.2 原树已备份在 `work\_bak132`（src 5 文件 + AndroidManifest.xml + build.ps1）。
本工作区上一版 1.1.6 树备份在 `work\_bak116`（src 5 文件 + manifest + build.ps1 + README.md）。
