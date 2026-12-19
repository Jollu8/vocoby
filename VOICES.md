# Озвучка Vocoby

Основные уровни A1–C2 полностью озвучены моделью Kokoro-82M v1.0 ONNX, голос af_heart (en-US). Для 4 504 вариантов произношения в словарях достаточно 4 467 разных MP3. Побайтно одинаковые записи хранятся один раз. В 69 пакетах около 41,7 МиБ аудио, моно 24 кГц, 64 кбит/с.

В «Подборка и настройки» → «Голосовые пакеты» выберите уровень или загрузку по мере обучения. Скачанные записи доступны офлайн. Для повторной сборки с уже установленными весами выполните из корня проекта

```sh
source "$HOME/.venvs/vocoby-tts/bin/activate"
python scripts/voice_packs.py --dry-run
python scripts/voice_packs.py --voice af_heart --resume
```

В аудировании A1–C2 по умолчанию при воспроизведении загружается пакет текущего слова. Режим «По мере обучения» ограничивает загрузку одним пакетом за 30 секунд. При экономии трафика или паузе доступны уже скачанные записи. После воспроизведения отображается имя голоса.

[Локальное демо](preview-af_heart.html) содержит 20 примеров для сравнения.

## Подготовка

Установите FFmpeg с libmp3lame и Python 3.11–3.13. Пример для macOS или Linux из корня проекта.

```sh
python3 -m venv "$HOME/.venvs/vocoby-tts"
source "$HOME/.venvs/vocoby-tts/bin/activate"
python -m pip install kokoro-onnx==0.4.9
curl -fL https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx -o "$VIRTUAL_ENV/kokoro-v1.0.onnx"
curl -fL https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin -o "$VIRTUAL_ENV/voices-v1.0.bin"
python scripts/voice_packs.py --dry-run
python scripts/voice_packs.py --voice af_heart --resume
```

Другой каталог весов задаётся через `--models`. Кеш отдельных MP3 и их контрольных сумм находится рядом с весами в `clips-v1/<voice>`. Если у проекта уже есть подходящий MP3 из `scripts/generate_audio.py`, скрипт проверяет его через FFmpeg и переиспользует. При обычном запуске проверяется декодирование, при `--resume` готовые файлы с совпадающей суммой пропускаются. Незавершённые файлы в пакеты не попадают.

Для сравнения другого голоса запустите в отдельной копии проекта `python scripts/voice_packs.py --demo --resume --voice af_bella` или другим женским американским голосом из [списка Kokoro](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md). Откройте созданный локально файл `preview-<voice>.html`. Он может ссылаться на локальный кеш. Не публикуйте его. В каталоге сайта одновременно активен один голос.

**Демо и запуск без уровня заменяют активный каталог пакетов.** Тестируйте голоса до полной сборки или в отдельной копии проекта. После выбора голоса выполните нужную команду.

```sh
python scripts/voice_packs.py --level A1 --pack-size 80 --voice af_heart --resume
python scripts/voice_packs.py --pack-size 80 --voice af_heart --resume
```

Для обновления повторите команду. При изменении общих слов или смене голоса пересоберите все уровни. Правила чтения омографов задаёт `scripts/audio_rules.json` по русскому значению. Если в одной карточке объединены разные значения, проверьте её вручную. После замены модели используйте новый каталог весов и обновите идентификатор версии в имени кеша и в ключе синтеза. Чтобы принудительно заменить старые исходные MP3, используйте `scripts/generate_audio.py --demo --redo apple` до упаковки в свежем кеше.

## Публикация и лицензии

Веса и виртуальное окружение оставляйте вне проекта. В GitHub Pages публикуются манифест, актуальные индексы и бинарные пакеты из `data/audio/en-US/`. Проверяйте размер артефакта и запускайте `npm test`. Обновления каталога проверяются при открытии настроек пакетов. Изменения оболочки требуют новой версии кеша в `sw.js`. Для локальной проверки используйте `npm start`, для публикации используйте HTTPS.

[Модель Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) и [файлы голосов, включая af_heart](https://huggingface.co/hexgrad/Kokoro-82M/tree/main/voices), размещены в репозитории с лицензией Apache-2.0. Отдельных условий для af_heart или ограничений на распространение готовых записей в карточке не указано. [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) распространяется по MIT. FFmpeg используется локально, [лицензия зависит от сборки](https://ffmpeg.org/legal.html). Движок, кодеки и веса на сайт не копируются.
