# Карта кода

- Start-Santa-Lab.cmd — вход Windows.
- app.py — HTTP loopback, проверка локального Origin и выдача токена на одну сессию.
- web/index.html — интерфейс, web/main.js — обработчики официального Web SDK и метрика.
- web/client.js — подготовленный бандл, обновляется npm run build.
- fish_benchmark.py — бенчмарк HTTPS и REST PCM.

## Интерфейс Windows

Корень Next.js — app/, компоненты — components/ui/, шлюз — app.py. Сборка экспортируется в out/. fish-profiles.json связывает модели с приватными агентами. Старый статический интерфейс web/ сохранён в предыдущем Git-коммите.

## v2

- `app/page.tsx` — экран звонка, настройки, SDK, индикатор голоса и таймер разговора.
- `app.py` — API звонка, маршрут администратора, ключ Fish Audio и проверка кода приглашения.
- `journal.py` — очередь SQLite WAL, журнал, выгрузка и время предыдущего звонка.
- `admin.html` — управление ключом и доступ к журналу.
- `deploy/Publish-Ru.ps1` и `deploy/install-ru.sh` — сборка и выкладка рядом с первой версией.
