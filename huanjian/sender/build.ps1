# 环间传图 APK 构建（无 Gradle：aapt2 -> javac -> d8 -> zipalign -> apksigner）
# 用法: powershell -ExecutionPolicy Bypass -File build.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$jdk  = 'C:\devtools\jdk-17.0.21.1+2'
$bt   = 'C:\Android\sdk\build-tools\34.0.0'
$aj   = 'C:\Android\sdk\platforms\android-34\android.jar'
$lib  = 'C:\apkbuild\xms-wearable-classes.jar'

$env:JAVA_HOME = $jdk
$env:PATH = (Join-Path $jdk 'bin') + ';' + $env:PATH

$out = Join-Path $root 'build'
$gen = Join-Path $out 'gen'
$cls = Join-Path $out 'classes'
$dex = Join-Path $out 'dex'

foreach ($d in @($out, $gen, $cls, $dex)) {
    if (Test-Path $d) { Remove-Item -LiteralPath $d -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

Write-Host '[1/6] aapt2 compile'
& (Join-Path $bt 'aapt2.exe') compile --dir (Join-Path $root 'res') -o (Join-Path $out 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

Write-Host '[2/6] aapt2 link'
& (Join-Path $bt 'aapt2.exe') link -o (Join-Path $out 'app.apk') -I $aj `
    --manifest (Join-Path $root 'AndroidManifest.xml') --java $gen `
    --min-sdk-version 24 --target-sdk-version 34 (Join-Path $out 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

Write-Host '[3/6] javac'
$srcs = @(Get-ChildItem (Join-Path $root 'src') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$srcs += @(Get-ChildItem $gen -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$argFile = Join-Path $out 'javac.args'
$lines = $srcs | ForEach-Object { '"' + ($_ -replace '\\', '/') + '"' }
[System.IO.File]::WriteAllLines($argFile, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
& (Join-Path $jdk 'bin\javac.exe') -encoding UTF-8 -nowarn -source 17 -target 17 `
    -classpath "$aj;$lib" -d $cls "@$argFile"
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

Write-Host '[4/6] d8'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$clsJar = Join-Path $out 'classes.jar'
[System.IO.Compression.ZipFile]::CreateFromDirectory($cls, $clsJar)
& (Join-Path $bt 'd8.bat') --release --min-api 24 --lib $aj `
    --output $dex $clsJar $lib
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

Write-Host '[5/6] 打入 classes.dex 并 zipalign'
$zip = [System.IO.Compression.ZipFile]::Open((Join-Path $out 'app.apk'), 'Update')
$dexFile = Join-Path $dex 'classes.dex'
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dexFile, 'classes.dex') | Out-Null
$zip.Dispose()

& (Join-Path $bt 'zipalign.exe') -f -p 4 (Join-Path $out 'app.apk') (Join-Path $out 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Host '[6/6] 签名（必须与手环 rpk 同一套证书，否则小米互联报 -6 fingerprint verify failed）'
# 证书来源：手环工程 sign/private.pem + sign/certificate.pem。
# apksigner 只吃 PKCS8 DER / PKCS12，项目里的 PEM 私钥是 PKCS8 但 apksigner 解析失败，
# 所以固定从 PEM 生成一份 PKCS12 keystore（口令 huanjian2026），幂等、可重建。
$ks = Join-Path $root 'sign\huanjian-album.p12'
$ksPass = 'huanjian2026'
$ksAlias = 'huanjian'
if (-not (Test-Path $ks)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ks) | Out-Null
    $pemKey  = Join-Path (Split-Path -Parent $root) 'huanjian-album\sign\private.pem'
    $pemCert = Join-Path (Split-Path -Parent $root) 'huanjian-album\sign\certificate.pem'
    if (-not (Test-Path $pemKey))  { throw ('缺少手环私钥：' + $pemKey) }
    if (-not (Test-Path $pemCert)) { throw ('缺少手环证书：' + $pemCert) }
    $ssl = @(
        'C:\Program Files\Git\usr\bin\openssl.exe',
        'C:\Program Files (x86)\Git\usr\bin\openssl.exe'
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $ssl) { throw '需要 openssl 从 PEM 生成 PKCS12（Git for Windows 自带）' }
    & $ssl pkcs12 -export -inkey $pemKey -in $pemCert -name $ksAlias `
        -passout ("pass:" + $ksPass) -out $ks
    if ($LASTEXITCODE -ne 0) { throw 'openssl pkcs12 failed' }
}

$final = Join-Path $root 'huanjian-sender-1.3.2.apk'
& (Join-Path $bt 'apksigner.bat') sign --ks $ks --ks-pass ("pass:" + $ksPass) `
    --ks-key-alias $ksAlias --key-pass ("pass:" + $ksPass) `
    --min-sdk-version 24 --out $final (Join-Path $out 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }

$certs = & (Join-Path $bt 'apksigner.bat') verify --print-certs $final
$certs | Select-Object -First 4
$apkSha = ($certs | Select-String 'SHA-256 digest' | Select-Object -First 1).ToString().Split(':')[-1].Trim()
$wantSha = '592012d53d7a76ca48c3ed8dd47458a81b3225593e5c494e1480e2b07ad9a812'
if ($apkSha -ne $wantSha) { throw ('APK 证书指纹不对：' + $apkSha + ' 应为 ' + $wantSha) }
Write-Host ('证书指纹 = 手环 rpk 证书 SHA-256  OK  (' + $apkSha.Substring(0,16) + '...)')
Write-Host ''
Write-Host ('APK : ' + $final)
Write-Host ('SIZE: ' + [math]::Round((Get-Item $final).Length / 1024.0, 1) + ' KB')
Write-Host ('SHA256: ' + (Get-FileHash $final -Algorithm SHA256).Hash)
