#!/bin/bash
# 环间传图 APK Linux 构建（无 Gradle：aapt2 -> javac -> d8 -> zipalign -> apksigner）
# 需要：JDK 17、Android SDK build-tools 34 + platform android-34、
#       xms-wearable-classes.jar（小米官方 Demo 的 xms-wearable-lib_1.4_release.aar 里解出 classes.jar 改名）、
#       sign/huanjian-album.p12（签名私钥，不入库，见备份包）
set -e
ROOT=$(cd "$(dirname "$0")" && pwd)
SDK=${ANDROID_SDK:-$HOME/Android/Sdk}
BT=$SDK/build-tools/34.0.0
AJ=$SDK/platforms/android-34/android.jar
LIB=${XMS_JAR:-$ROOT/xms-wearable-classes.jar}
OUT=$ROOT/build
rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"
"$BT/aapt2" compile --dir "$ROOT/res" -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/app.apk" -I "$AJ" --manifest "$ROOT/AndroidManifest.xml" \
  --java "$OUT/gen" --min-sdk-version 24 --target-sdk-version 34 "$OUT/res.zip"
find "$ROOT/src" "$OUT/gen" -name "*.java" > "$OUT/srcs.txt"
javac -encoding UTF-8 -nowarn -source 17 -target 17 -classpath "$AJ:$LIB" -d "$OUT/classes" @"$OUT/srcs.txt"
(cd "$OUT/classes" && jar cf "$OUT/classes.jar" .)
"$BT/d8" --release --min-api 24 --lib "$AJ" --output "$OUT/dex" "$OUT/classes.jar" "$LIB"
(cd "$OUT" && zip -q app.apk -j dex/classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/app.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$ROOT/sign/huanjian-album.p12" --ks-pass pass:huanjian2026 \
  --ks-key-alias huanjian --key-pass pass:huanjian2026 --min-sdk-version 24 \
  --out "$ROOT/huanjian-sender.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify --print-certs "$ROOT/huanjian-sender.apk" | head -2
echo "APK: $ROOT/huanjian-sender.apk"
