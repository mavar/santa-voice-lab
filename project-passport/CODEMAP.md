# Карта кода

Для связей между несколькими частями проекта используйте `graphify query "session call settings admin journal" --budget 400` из корня. Индекс `graphify-out/graph.json` создаётся локально командой `graphify update .`. Граф помогает выбрать файлы для точечной проверки.

- `Start-Santa-Lab.cmd` — локальный запуск Windows.
- `app/page.tsx` — экран звонка, настройки пользователя и завершение разговора.
- `app/call-sounds.ts` — гудки дозвона и отбоя.
- `app.py` — токен голосовой сессии, защищённые настройки таймера, баланс и ключ Fish Audio.
- `fish-profiles.json` — базовые привязки приватных профилей Fish Audio.
- `journal.py` — SQLite WAL, очередь записи, журнал и выгрузка.
- `admin.html` — пароль администратора, настройки таймера, баланс, журнал и подключение ключа.
- `deploy/Publish-Ru.ps1`, `deploy/install-ru.sh` и `deploy/Smoke-Ru.cjs` — выкладка и проверка сайта.


- `app/voices/page.tsx` — каталог, единый аудиоплеер, очередь и рейтинг.
- `voice_lab.py` — каталог, голосование и выбор голоса в SQLite.
- `generate_voice_samples.py` и `capture_voice_samples.py` — повторяемый синтез и запись образцов.

Каталог записей и жесты — `app/voices/page.tsx`. API каталога — `app.py`. Агрегирование оценок и SQLite — `voice_lab.py`. Проверка каталога на мобильном экране — `deploy/Smoke-Voice-Catalog.cjs`.
