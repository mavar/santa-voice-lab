param([string]$Release = 'v2.0.0', [string]$Remote = 'ru')
$ErrorActionPreference = 'Stop'
if ($Release -notmatch '^[A-Za-z0-9._-]+$' -or $Release -in '.', '..') { throw 'Invalid release identifier' }
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$env:NEXT_PUBLIC_SANTA_BASE_PATH = '/v2'
$env:NEXT_TELEMETRY_DISABLED = '1'
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Next.js build failed' }
$archive = Join-Path ([IO.Path]::GetTempPath()) "santa-web-$Release.tgz"
tar.exe -czf $archive app.py journal.py voice_lab.py generate_voice_samples.py capture_voice_samples.py run_voice_capture.py admin.html fish-profiles.json requirements.txt out
if ($LASTEXITCODE -ne 0) { throw 'Archive failed' }
ssh -o BatchMode=yes $Remote 'install -d -m 0755 /opt/santa-web-v2'
if ($LASTEXITCODE -ne 0) { throw 'SSH setup failed' }
scp -q -o BatchMode=yes $archive "${Remote}:/opt/santa-web-v2/$Release.tgz"
if ($LASTEXITCODE -ne 0) { throw 'Upload failed' }
Get-Content -Raw -Encoding utf8 -LiteralPath 'deploy/install-ru.sh' | ssh -o BatchMode=yes $Remote "tr -d '\r' | bash -s -- $Release"
if ($LASTEXITCODE -ne 0) { throw 'Deployment failed' }
