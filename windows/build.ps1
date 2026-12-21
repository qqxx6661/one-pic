$ErrorActionPreference="Stop"
$version=node -p 'require("./package.json").version'
$app='dist-win/app'
dotnet publish windows/OnePic.csproj -c Release -r win-x64 --self-contained true -o $app "-p:Version=$version"
if($LASTEXITCODE){throw 'Build failed'}
New-Item -ItemType Directory -Force "$app/runtime/node_modules","$app/server","$app/dist" | Out-Null
Copy-Item (Get-Command node.exe).Source "$app/node.exe"
Copy-Item .win-codec/*,windows/ffmpeg.sh,windows/recovery.cmd,dist-mac/NOTICES.txt "$app/"
Copy-Item server/*.mjs,server/vision-terms.json "$app/server/"
Copy-Item dist-mac/site/index.html,dist-mac/site/assets "$app/dist/" -Recurse
Copy-Item macos/runtime/*.mjs,macos/runtime/package.json "$app/runtime/"
foreach($d in '@sctg','app-root-path','buffer','base64-js','ieee754','jpeg-js','onnxruntime-common'){
  Copy-Item "macos/runtime/node_modules/$d" "$app/runtime/node_modules/" -Recurse
}
$ort="macos/runtime/node_modules/onnxruntime-node"
$out="$app/runtime/node_modules/onnxruntime-node"
New-Item -ItemType Directory -Force "$out/bin/napi-v6/win32" | Out-Null
Copy-Item "$ort/dist","$ort/package.json" "$out/" -Recurse
Copy-Item "$ort/bin/napi-v6/win32/x64" "$out/bin/napi-v6/win32/" -Recurse
foreach($file in 'LICENSE','ThirdPartyNotices.txt'){
  curl.exe -fsSL --retry 3 "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.23.2/$file" -o "$app/ORT-$file.txt"
  if($LASTEXITCODE){throw 'Missing notices'}
}
$nodeVersion=node -v
curl.exe -fsSL --retry 3 "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -o "$app/node-LICENSE.txt"
if($LASTEXITCODE){throw 'Missing Node license'}
node windows/check.mjs
if($LASTEXITCODE){throw 'Packaged application check failed'}
if(!(Test-Path "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe")){ choco install innosetup --yes --no-progress }
& "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" /Qp "/DVersion=$version" windows/installer.iss
if($LASTEXITCODE){throw 'Installer failed'}
