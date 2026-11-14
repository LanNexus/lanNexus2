$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
  & cl.exe /nologo /W4 /WX /O2 /DUNICODE /D_UNICODE owner.c /Fe:lannexus-owner.exe /link advapi32.lib
  if ($LASTEXITCODE -ne 0) { throw 'Native lifecycle supervisor build failed' }
} finally { Pop-Location }
