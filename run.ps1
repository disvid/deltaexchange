# Creates the environment on first run, then starts the app on http://localhost:8000
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) { python -m venv .venv }
.\.venv\Scripts\python -m pip install -q -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env; Write-Host "Created .env - add your Delta testnet key, then run again for live orders." }
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
