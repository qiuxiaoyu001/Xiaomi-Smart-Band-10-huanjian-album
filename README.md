# 小米手环10 环间相册

手环端 Vela 快应用（`huanjian/album`）+ 手机端发送 APK（`huanjian/sender`），包名同为 `com.huanjian.album`，两端必须同包名、同签名才能互联。

## 当前版本

- 手环端 1.0.38：旋转（样式类切换 + px 原点）、放大拖动不缩小/不误翻页、双击回 1x 后左右滑切图、铺满右划补偿、照片按传输时间正序、切片高清图拼整张显示
- 手机端 1.3.4：高清切片档位（整图缩到 424 宽、切 212 宽条带逐张发）、表盘取景、自定义框、成图旋转
- 成品在 `huanjian/releases/`

## 切片高清原理

单图宽度 212 是手环解码器硬限制（超宽色度错位）。手机端把整图缩到 424 宽后切成多张 212 宽条带（文件名 `_a`、`_b`…，标题带 `T列x行`），手环端存多个小文件、列表合成一张、查看时无缝拼成整张一起放大拖动，放大看真像素。旧照片仍原清晰度，新传才高清。

## 构建

- 手环端：`cd huanjian/album && npm install && npm run release`（签名私钥放 `sign/private.pem`，不入库）
- 手机端 Windows：`huanjian/sender/build.ps1`；Linux：`huanjian/sender/build.sh`（需 JDK 17、Android build-tools 34、platform android-34、`xms-wearable-classes.jar`、`sign/huanjian-album.p12`）

## 注意

- 签名私钥（private.pem / huanjian-album.p12）不在仓库里，单独备份；丢了就无法覆盖安装、两端互联报指纹错误
- Vela 上内联样式拼 transform 会重启，旋转必须走样式类；transform-origin 只认 px
