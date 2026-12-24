$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$android = Join-Path $project 'android'
$build = Join-Path $android 'build'
$downloads = Join-Path $project 'downloads'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$tools = Join-Path $sdk 'build-tools\36.0.0'
$jar = Join-Path $sdk 'platforms\android-36\android.jar'
if (!(Test-Path -LiteralPath $jar)) { throw 'Android SDK platform 36 and build tools 36.0.0 are required.' }
function Run-Tool($executable, [string[]]$arguments) {
    & $executable @arguments
    if ($LASTEXITCODE -ne 0) { throw "$executable failed ($LASTEXITCODE)." }
}
$classes = Join-Path $build 'classes'
$dex = Join-Path $build 'dex'
$data = Join-Path $project '.muixon-data'
New-Item -ItemType Directory -Force -Path $build,$classes,$dex,$downloads,$data | Out-Null
$resourceZip = Join-Path $build 'resources.zip'
$unsigned = Join-Path $build 'unsigned.apk'
$aligned = Join-Path $build 'aligned.apk'
$assets = Join-Path $build 'assets'
$workspace = Join-Path $assets 'workspace'
New-Item -ItemType Directory -Force -Path $workspace | Out-Null
Get-ChildItem -LiteralPath (Join-Path $android 'assets\workspace') -File | Copy-Item -Destination $workspace -Force
$esbuild = Join-Path $project 'node_modules\esbuild-wasm'
Copy-Item -LiteralPath (Join-Path $esbuild 'lib\browser.min.js') -Destination (Join-Path $workspace 'esbuild.js') -Force
Copy-Item -LiteralPath (Join-Path $esbuild 'esbuild.wasm') -Destination $workspace -Force
Copy-Item -LiteralPath (Join-Path $esbuild 'LICENSE.md') -Destination (Join-Path $workspace 'esbuild-LICENSE.md') -Force
Run-Tool (Join-Path $tools 'aapt2.exe') @('compile','--dir',(Join-Path $android 'res'),'-o',$resourceZip)
Run-Tool (Join-Path $tools 'aapt2.exe') @('link','-I',$jar,'--manifest',(Join-Path $android 'AndroidManifest.xml'),'-o',$unsigned,$resourceZip)
$sourceFiles = @(Get-ChildItem -LiteralPath (Join-Path $android 'src') -Recurse -Filter '*.java' | ForEach-Object FullName)
Run-Tool 'javac.exe' (@('--release','8','-classpath',$jar,'-d',$classes)+$sourceFiles)
$classFiles = @(Get-ChildItem -LiteralPath $classes -Recurse -Filter '*.class' | ForEach-Object FullName)
Run-Tool (Join-Path $tools 'd8.bat') (@('--lib',$jar,'--min-api','26','--output',$dex)+$classFiles)
# The JDK ZIP writer uses forward slashes for asset entries on Windows.
Run-Tool 'jar.exe' @('uf',$unsigned,'-C',$dex,'classes.dex','-C',$build,'assets')
Run-Tool (Join-Path $tools 'zipalign.exe') @('-f','4',$unsigned,$aligned)
$keystore = Join-Path $data 'android-signing.jks'
if (!(Test-Path -LiteralPath $keystore)) { Run-Tool 'keytool.exe' @('-genkeypair','-keystore',$keystore,'-alias','muixon','-storepass','muixon-local-debug','-keypass','muixon-local-debug','-dname','CN=Muixon Local Build','-keyalg','RSA','-keysize','2048','-validity','10000') }
$apk = Join-Path $downloads 'Muixon-Android.apk'
Run-Tool (Join-Path $tools 'apksigner.bat') @('sign','--ks',$keystore,'--ks-key-alias','muixon','--ks-pass','pass:muixon-local-debug','--key-pass','pass:muixon-local-debug','--out',$apk,$aligned)
Run-Tool (Join-Path $tools 'apksigner.bat') @('verify','--verbose',$apk)
Write-Output "Created $apk"
