@echo off
setlocal
cd /d "%~dp0"
set "SANTA_GPU_ROOT=%~d0\SantaGpuBenchmark\packages"
if not exist "%SANTA_GPU_ROOT%\onnxruntime\capi\onnxruntime_providers_cuda.dll" goto launch
set "SANTA_TTS_PROVIDER=cuda"
set "PYTHONPATH=%SANTA_GPU_ROOT%;%PYTHONPATH%"
for /d %%D in ("%SANTA_GPU_ROOT%\nvidia\*") do call set "PATH=%%~fD\bin;%%PATH%%"
:launch
start "" ".venv\Scripts\pythonw.exe" -m lab.phone_pilot
