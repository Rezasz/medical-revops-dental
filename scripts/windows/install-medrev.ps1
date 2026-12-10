<#
.SYNOPSIS
  Installs and starts Medical RevOps (dental) on this Windows machine. Run it again any time: it is idempotent.

.DESCRIPTION
  1. Elevates itself to Administrator.
  2. Installs WSL2, Docker Desktop and Git when missing (winget). If a reboot is needed it registers itself to
     run again after sign-in, then reboots.
  3. Starts Docker Desktop and waits for the engine.
  4. Clones https://github.com/Rezasz/medical-revops-dental to C:\apps\medical-revops-dental (or pulls).
  5. Writes .env with freshly generated secrets, once. The owner password is printed and saved to
     C:\apps\medical-revops-dental\OWNER-LOGIN.txt.
  6. Builds and starts the two containers, waits for /api/health, opens http://localhost:3000.

.PARAMETER Domain
  Optional. A DNS name already pointing at this machine (e.g. app.example.com), with ports 80 and 443 forwarded.
  Adds a Caddy reverse proxy with automatic HTTPS. Without it, the app is reachable on this machine only.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-medrev.ps1
  powershell -ExecutionPolicy Bypass -File .\install-medrev.ps1 -Domain app.example.com
#>
param(
  [string]$Domain = ''
)

$ErrorActionPreference = 'Stop'
$RepoUrl   = 'https://github.com/Rezasz/medical-revops-dental'
$AppDir    = 'C:\apps\medical-revops-dental'
$ScriptPath = $MyInvocation.MyCommand.Path

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Ok($msg)   { Write-Host "    $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "    $msg" -ForegroundColor Yellow }

# ── 0. Elevate ─────────────────────────────────────────────────────────────────────────────────────────────────
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host 'Restarting as Administrator...'
  $args = "-NoExit -ExecutionPolicy Bypass -File `"$ScriptPath`""
  if ($Domain) { $args += " -Domain $Domain" }
  Start-Process powershell -Verb RunAs -ArgumentList $args
  exit
}

# Remove a leftover post-reboot entry from an earlier run.
$runOnce = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
Remove-ItemProperty -Path $runOnce -Name 'MedRevInstall' -ErrorAction SilentlyContinue

function Register-Rerun {
  $cmd = "powershell -ExecutionPolicy Bypass -Command `"Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -ExecutionPolicy Bypass -File \`"$ScriptPath\`"" +
         $(if ($Domain) { " -Domain $Domain" } else { '' }) + "'`""
  New-Item -Path $runOnce -Force | Out-Null
  Set-ItemProperty -Path $runOnce -Name 'MedRevInstall' -Value $cmd
}

function Reboot-And-Continue($why) {
  Warn $why
  Warn 'This script will run again by itself after you sign in. Rebooting in 20 seconds (Ctrl+C to cancel).'
  Register-Rerun
  Start-Sleep -Seconds 20
  Restart-Computer -Force
  exit
}

# ── 1. Prerequisites ───────────────────────────────────────────────────────────────────────────────────────────
Step 'Checking prerequisites'
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  throw 'winget is missing. Install "App Installer" from the Microsoft Store, then run this script again.'
}

$needReboot = $false

$wslState = (Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Windows-Subsystem-Linux).State
$vmpState = (Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform).State
if ($wslState -ne 'Enabled' -or $vmpState -ne 'Enabled') {
  Step 'Enabling WSL2 (needed by Docker Desktop)'
  wsl --install --no-distribution | Out-Null
  $needReboot = $true
} else { Ok 'WSL2 features enabled' }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Step 'Installing Git'
  winget install -e --id Git.Git --silent --accept-source-agreements --accept-package-agreements | Out-Null
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
} else { Ok 'Git present' }

$dockerExe = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
if (-not (Test-Path $dockerExe)) {
  Step 'Installing Docker Desktop (several minutes)'
  winget install -e --id Docker.DockerDesktop --silent --accept-source-agreements --accept-package-agreements | Out-Null
  $needReboot = $true
} else { Ok 'Docker Desktop present' }

if ($needReboot) { Reboot-And-Continue 'Windows needs a reboot to finish enabling WSL2 / Docker Desktop.' }

# Make sure the current shell sees docker and git even if they were installed moments ago.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')

# ── 2. Docker engine ───────────────────────────────────────────────────────────────────────────────────────────
Step 'Starting Docker Desktop'
# Start at sign-in, so the app comes back after every reboot.
$settings = "$env:APPDATA\Docker\settings-store.json"
if (-not (Test-Path $settings)) { $settings = "$env:APPDATA\Docker\settings.json" }
if (Test-Path $settings) {
  try {
    $j = Get-Content $settings -Raw | ConvertFrom-Json
    if ($j.PSObject.Properties.Name -contains 'AutoStart') { $j.AutoStart = $true } else { $j | Add-Member -NotePropertyName AutoStart -NotePropertyValue $true }
    $j | ConvertTo-Json -Depth 20 | Set-Content $settings
  } catch { Warn 'Could not set Docker auto-start; enable it in Docker Desktop > Settings > General.' }
}
if (-not (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue)) { Start-Process $dockerExe }

$deadline = (Get-Date).AddMinutes(8)
$engineUp = $false
while ((Get-Date) -lt $deadline) {
  & docker info 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { $engineUp = $true; break }
  Write-Host '    waiting for the Docker engine... (first launch: accept the Docker terms in its window)'
  Start-Sleep -Seconds 10
}
if (-not $engineUp) { throw 'Docker engine did not start in 8 minutes. Open Docker Desktop, finish its setup, then run this script again.' }
Ok 'Docker engine running'

# ── 3. Source ──────────────────────────────────────────────────────────────────────────────────────────────────
Step 'Getting the source'
New-Item -ItemType Directory -Force (Split-Path $AppDir) | Out-Null
if (Test-Path "$AppDir\.git") {
  git -C $AppDir pull --ff-only
  Ok 'Updated existing clone'
} else {
  git clone $RepoUrl $AppDir
  Ok "Cloned to $AppDir"
}
Set-Location $AppDir

# ── 4. .env ────────────────────────────────────────────────────────────────────────────────────────────────────
function New-Hex {
  $b = [byte[]]::new(32); [System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
  ($b | ForEach-Object { $_.ToString('x2') }) -join ''
}
function New-Base64Key {
  $b = [byte[]]::new(32); [System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
  [Convert]::ToBase64String($b)
}

$PublicUrl = if ($Domain) { "https://$Domain" } else { 'http://localhost:3000' }
$SimUrl    = if ($Domain) { '' } else { 'http://localhost:4100/sim' }

if (Test-Path "$AppDir\.env") {
  Step '.env exists, keeping its secrets'
  # Keep PUBLIC_URL / SIMULATOR_URL in step with the -Domain choice.
  $env_text = Get-Content "$AppDir\.env" -Raw
  $env_text = [regex]::Replace($env_text, '(?m)^PUBLIC_URL=.*$', "PUBLIC_URL=$PublicUrl")
  $env_text = [regex]::Replace($env_text, '(?m)^SIMULATOR_URL=.*$', "SIMULATOR_URL=$SimUrl")
  [System.IO.File]::WriteAllText("$AppDir\.env", $env_text)
} else {
  Step 'Writing .env with new secrets'
  $AdminPass = (New-Hex).Substring(0, 24)
  $mockKeys = 'MOCKS_ADMIN_TOKEN','MOCKS_SIMULATOR_TOKEN','MOCK_DENTRIX_TOKEN','MOCK_ELIGIBILITY_TOKEN',
    'MOCK_PAYER_PORTAL_TOKEN','MOCK_REFERRAL_NETWORK_TOKEN','MOCK_REVIEWS_TOKEN','MOCK_REVIEWS_WEBHOOK_SECRET',
    'MOCK_SOCIAL_TOKEN','MOCK_SOCIAL_WEBHOOK_SECRET','MOCK_VISIBILITY_TOKEN','MOCK_ADS_TOKEN','MOCK_ADS_WEBHOOK_SECRET',
    'MOCK_SMS_API_KEY','MOCK_SMS_WEBHOOK_SECRET','MOCK_EMAIL_API_KEY','MOCK_EMAIL_WEBHOOK_SECRET',
    'MOCK_VOICE_API_KEY','MOCK_VOICE_WEBHOOK_SECRET'
  $lines = @(
    'ADMIN_USERNAME=owner'
    "ADMIN_PASSWORD=$AdminPass"
    'WA_BUSINESS_NUMBER=+16025550190'
    "SESSION_SECRET=$(New-Hex)"
    "SETTINGS_KEY=$(New-Base64Key)"
    "PUBLIC_URL=$PublicUrl"
    'SITE_HOST='
    'SEED_CONNECTORS=mocks'
    "SIMULATOR_URL=$SimUrl"
    'SUPPORT_EMAIL=support@example.com'
    'DATA_MODE=fictional'
    'INSTALL_PROFILE=atlantic'
    'DEMO_HISTORY=on'
    '# Optional AI keys: fill ONE before the first start to enable the assistant'
    'OPENAI_API_KEY='
    'DEEPINFRA_API_KEY='
    'LLM_PROVIDER='
    'LLM_MODEL='
  )
  foreach ($k in $mockKeys) { $lines += "$k=$(New-Hex)" }
  [System.IO.File]::WriteAllText("$AppDir\.env", (($lines -join "`n") + "`n"))
  $login = "Medical RevOps owner sign-in`nURL:      $PublicUrl`nUser:     owner`nPassword: $AdminPass`n"
  [System.IO.File]::WriteAllText("$AppDir\OWNER-LOGIN.txt", $login)
  Ok "Secrets written. Owner password saved to $AppDir\OWNER-LOGIN.txt"
}

# ── 5. Optional HTTPS (Caddy) ──────────────────────────────────────────────────────────────────────────────────
$composeFiles = @('-f', 'docker-compose.yml')
if ($Domain) {
  Step "Configuring HTTPS for $Domain and site.$Domain"
  @"
$Domain, site.$Domain {
    reverse_proxy app:3000
    log {
        output file /data/access.log
        format filter {
            request>uri query { delete q }
        }
    }
}
"@ | Set-Content -Encoding ascii "$AppDir\Caddyfile"
  @"
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - '80:80'
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    depends_on:
      - app
volumes:
  caddy-data:
"@ | Set-Content -Encoding ascii "$AppDir\docker-compose.caddy.yml"
  foreach ($p in 80, 443) {
    if (-not (Get-NetFirewallRule -DisplayName "MedRev $p" -ErrorAction SilentlyContinue)) {
      New-NetFirewallRule -DisplayName "MedRev $p" -Direction Inbound -Protocol TCP -LocalPort $p -Action Allow | Out-Null
    }
  }
  $composeFiles += @('-f', 'docker-compose.caddy.yml')
}

# ── 6. Build and start ─────────────────────────────────────────────────────────────────────────────────────────
Step 'Checking configuration'
& docker compose @composeFiles config --quiet
if ($LASTEXITCODE -ne 0) { throw 'docker compose config failed: a required key is missing from .env (see the message above).' }

Step 'Building and starting (first time: 5 to 10 minutes)'
& docker compose @composeFiles up --build -d
if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed; see the output above.' }

Step 'Waiting for the app to become healthy'
$deadline = (Get-Date).AddMinutes(5)
$healthy = $false
while ((Get-Date) -lt $deadline) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 5
    if ($r.StatusCode -eq 200) { $healthy = $true; break }
  } catch { }
  Start-Sleep -Seconds 5
}
if (-not $healthy) {
  & docker compose @composeFiles logs --tail 80 app
  throw 'The app did not answer /api/health within 5 minutes. Logs above.'
}
Ok 'App healthy on http://127.0.0.1:3000/api/health'
try {
  $m = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4100/health' -TimeoutSec 5
  if ($m.StatusCode -eq 200) { Ok 'Mocks healthy on http://127.0.0.1:4100/health' }
} catch { Warn 'Mocks not healthy yet; the app retries its connectors on its own.' }

# ── 7. Done ────────────────────────────────────────────────────────────────────────────────────────────────────
Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host ' Medical RevOps is running.' -ForegroundColor Green
Write-Host "   App:        $PublicUrl"
if (-not $Domain) { Write-Host '   Simulator:  http://localhost:4100/sim' }
Write-Host "   Sign-in:    Owner sign-in, see $AppDir\OWNER-LOGIN.txt"
if ($Domain) { Write-Host '   HTTPS:      Caddy fetches the certificate once DNS points here (can take a minute).' }
Write-Host ' Containers restart on their own after a reboot.'
Write-Host ' To update later: run this script again.'
Write-Host '============================================================' -ForegroundColor Green
if (Test-Path "$AppDir\OWNER-LOGIN.txt") { Get-Content "$AppDir\OWNER-LOGIN.txt" }
Start-Process $PublicUrl
