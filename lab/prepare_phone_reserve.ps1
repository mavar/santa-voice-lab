$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$root = Split-Path $PSScriptRoot -Parent
$data = if ($env:SANTA_DATA) { $env:SANTA_DATA } else { Join-Path $root 'lab_data' }
New-Item -ItemType Directory -Force $data | Out-Null
$source = Join-Path $env:TEMP ('santa-reserve-' + [guid]::NewGuid() + '.wav')
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voice.SelectVoice('Microsoft Pavel')
    $voice.Rate = -1
    $voice.SetOutputToWaveFile($source)
    $voice.Speak('Здравствуй, дружок! Снежная буря прервала нашу связь. Но я всё равно желаю тебе доброго Нового года! Загадай желание. Пусть в новом году будет больше радости и тёплых встреч.')
    $voice.SetOutputToNull()
    & ffmpeg -nostdin -loglevel error -y -i $source -ac 1 -ar 44100 -c:a pcm_s16le (Join-Path $data 'phone-offline.wav')
    if ($LASTEXITCODE) { throw 'Не удалось подготовить резервное аудио.' }
} finally {
    $voice.Dispose()
    if (Test-Path -LiteralPath $source) { Remove-Item -LiteralPath $source }
}
