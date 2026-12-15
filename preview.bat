@echo off
setlocal
cd /d "%~dp0"
rem Preview locally on a COPY of the database (backend\gold_preview.db). gold_data.db is never touched.
echo [1/3] Copying database to backend\gold_preview.db ...
copy /Y backend\gold_data.db backend\gold_preview.db >nul
if errorlevel 1 ( echo Copy failed - is backend\gold_data.db there? & pause & exit /b 1 )

echo [2/3] Checking Python packages ...
python -c "import fastapi, sqlalchemy, uvicorn" 2>nul || python -m pip install -r backend\requirements.txt

echo [3/3] Starting backend (port 8000) and frontend (port 3000) ...
set "DATABASE_URL=sqlite:///./gold_preview.db"
set "BROWSER=none"
set "ENABLE_DOCS=1"
start "gold backend PREVIEW" /D "%~dp0backend" cmd /k python -m uvicorn main:app --port 8000
start "gold frontend PREVIEW" /D "%~dp0" cmd /k npm start
echo.
echo Open http://localhost:3000 when "Compiled" shows in the frontend window.
echo Close the two windows to stop. Delete backend\gold_preview.db any time.
pause
