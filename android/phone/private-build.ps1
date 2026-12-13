# Local builds only. Neither the signing identity nor the phone's catalog belongs in Git.
param([switch]$SignOnly)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'HeyKasa\Android-Development'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$bin = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
$jar = Join-Path $bin 'lib\apksigner.jar'
$java = Join-Path $env:JAVA_HOME 'bin\java.exe'
$key = Join-Path $root 'phone.p12'
$protected = Join-Path $root 'phone.dpapi'
$identity = 'heykasa-phone'
$release = Join-Path $PSScriptRoot 'build\outputs\apk\release\HeyKasaPhone-release-unsigned.apk'
$target = Join-Path $root 'HeyKasa-Phone-1.apk'
$prior = $env:HEYKASA_MEDIA_ORIGIN
try {
    if (!$SignOnly) {
        $info = tailscale status --json | ConvertFrom-Json
        if ($info.BackendState -ne 'Running' -or !$info.Self.DNSName) { throw 'Tailscale unavailable.' }
        $env:HEYKASA_MEDIA_ORIGIN = 'https://' + $info.Self.DNSName.TrimEnd('.') + ':9445'
        python (Join-Path $PSScriptRoot 'prepare_catalog.py')
        if ($LASTEXITCODE) { throw 'Indexing failed.' }
        & (Join-Path $PSScriptRoot '..\gradlew.bat') -p $PSScriptRoot assembleRelease
        if ($LASTEXITCODE) { throw 'Android build failed.' }
    }
    if (!(Test-Path -LiteralPath $release)) {throw 'Release APK missing.'}
    if (!(Test-Path -LiteralPath $protected)) {
        if (Test-Path -LiteralPath $key) { throw 'Restore the existing signing identity before continuing.' }
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        $bytes=New-Object byte[] 36
        $rng.GetBytes($bytes)
        $rng.Dispose()
        ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | ConvertFrom-SecureString |
            Set-Content -LiteralPath $protected -Encoding ascii
    }
    $secret=(Get-Content -LiteralPath $protected | ConvertTo-SecureString)
    $env:HEYKASA_PHONE_SIGN=[Net.NetworkCredential]::new('', $secret).Password
    if (!(Test-Path -LiteralPath $key)) {
        & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -alias $identity -keystore $key -storetype PKCS12 -keyalg RSA -keysize 3072 -validity 10000 -storepass:env HEYKASA_PHONE_SIGN -dname "CN=HeyKasa Private Android"
        if ($LASTEXITCODE) { throw 'Could not initialize the local signing key.' }
    }
    & $java -jar $jar sign --ks $key --ks-key-alias $identity --ks-pass env:HEYKASA_PHONE_SIGN --v4-signing-enabled false --out $target $release
    if ($LASTEXITCODE) { throw 'APK signing failed.' }
    & $java -jar $jar verify --verbose $target
    if ($LASTEXITCODE) { throw 'APK verification failed.' }
    Get-FileHash -LiteralPath $target -Algorithm SHA256
} finally {
    $env:HEYKASA_PHONE_SIGN=$null
    $env:HEYKASA_MEDIA_ORIGIN=$prior
}
