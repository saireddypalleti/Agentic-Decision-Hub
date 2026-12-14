$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$UvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $UvicornExe)) {
    Write-Error "Backend virtual environment not found at $UvicornExe"
    exit 1
}

Write-Host "Starting Glass-Box NBA Decision Engine..." -ForegroundColor Cyan
Write-Host "  Backend API : http://localhost:8000 (docs: http://localhost:8000/docs)" -ForegroundColor Green
Write-Host "  Workbench UI: http://localhost:3000" -ForegroundColor Green
Write-Host "Press Ctrl+C to stop both servers.`n" -ForegroundColor Yellow

$backendJob = Start-Job -ScriptBlock {
    param($dir, $exe)
    Set-Location $dir
    & $exe app.main:app --host 127.0.0.1 --port 8000 --reload 2>&1
} -ArgumentList $BackendDir, $UvicornExe

$frontendJob = Start-Job -ScriptBlock {
    param($dir)
    Set-Location $dir
    npm run dev 2>&1
} -ArgumentList $FrontendDir

try {
    while ($true) {
        Receive-Job $backendJob | ForEach-Object { Write-Host "[backend]  $_" -ForegroundColor DarkCyan }
        Receive-Job $frontendJob | ForEach-Object { Write-Host "[frontend] $_" -ForegroundColor DarkMagenta }

        if ($backendJob.State -eq "Failed" -or $frontendJob.State -eq "Failed") {
            Write-Host "One of the servers exited unexpectedly." -ForegroundColor Red
            break
        }
        Start-Sleep -Milliseconds 300
    }
}
finally {
    Write-Host "`nStopping servers..." -ForegroundColor Yellow
    Stop-Job $backendJob, $frontendJob -ErrorAction SilentlyContinue
    Remove-Job $backendJob, $frontendJob -Force -ErrorAction SilentlyContinue
    Write-Host "Both servers stopped." -ForegroundColor Green
}
