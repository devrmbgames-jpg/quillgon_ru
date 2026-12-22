# Quillgon RU

Русская версия Quillgon — локальная среда для планирования, написания и редактирования романов, сценариев и мемуаров. В основе остаётся оригинальный движок: граф сюжета, память, хронология, характеры и знания персонажей, реестр завязок и раскрытий, проверка согласованности и история Git.

Оригинальная документация: [README.md](README.md). Ветка русификации: `dev_ru`.

## Установка на Windows

Требуются Node.js 22 или новее, pnpm 10 и Git. Для генерации через подписку ChatGPT нужен авторизованный Codex CLI. VSCode необязателен.

```powershell
node --version
pnpm --version
git --version
codex login status
```

Если Codex уже авторизован, входить повторно не нужно. Если нет, выполните `codex login` и выберите вход через ChatGPT.

```powershell
git clone -b dev_ru https://github.com/devrmbgames-jpg/quillgon_ru.git
cd quillgon_ru
pnpm install --frozen-lockfile
pnpm desktop
```

Если проект уже скачан:

```powershell
git fetch origin
git switch dev_ru
git pull --ff-only origin dev_ru
pnpm install --frozen-lockfile
pnpm desktop
```

Если при установке Windows не находит node.exe, проверьте `where.exe node` и установите Node.js LTS. Перезапустите терминал, затем повторите установку. Скачанные зависимости pnpm обычно использует из кеша.

## Запуск в браузере или CLI

```powershell
pnpm build
pnpm serve
```

Откройте http://127.0.0.1:4317. Для работы только через CLI собирать интерфейс не требуется.

```powershell
pnpm quillgon init D:/Books/MyNovel --title "Мой роман" --words 80000 --codex
$env:QUILLGON_PROJECT = "D:/Books/MyNovel"
pnpm quillgon help
```

В демонстрационном режиме `--offline` используется тестовый текст без запросов к ИИ. Это не полноценная генерация.

## Настройка моделей и рассуждений

В интерфейсе: Настройки → ИИ и расход → Расширенные настройки: выбор моделей. У каждой группы можно указать модель и провайдера; агентам назначаются группы и индивидуальные уровни рассуждений. Настройки хранятся в `book.yaml` романа, а не в репозитории приложения.

```yaml
models:
  frontier:
    provider: codex
    model: ""
    effort: high
  mid:
    provider: codex
    model: ""
    effort: medium
  small:
    provider: codex
    model: ""
    effort: low
  reader:
    provider: codex
    model: ""
    effort: medium
agents:
  planner: frontier
  writer: mid
  editor: mid
  extractor: small
  continuity: mid
  judge: small
  reader: reader
efforts:
  planner: high
  writer: high
  editor: medium
  extractor: low
  continuity: medium
  judge: low
  reader: medium
```

Пустое имя модели использует модель Codex по умолчанию. Можно вписать конкретный ID из доступных вашему аккаунту моделей. Поддержка уровней low, medium, high, xhigh и max зависит от модели. Вызовы Codex расходуют квоту подписки, даже если в отчёте указана нулевая стоимость API.

## Рабочий процесс

| Команда после `pnpm quillgon` | Назначение |
|---|---|
| `spark` | Поиск и развитие идеи |
| `intent` | Утверждение замысла |
| `plan` | Сюжетные повороты и структура |
| `cards all` | Планы сцен |
| `write s01` | Написать одну сцену |
| `write all` | Написать все сцены |
| `status` | Состояние книги |
| `ledger` | Завязки, чеховские ружья и раскрытия |
| `check --mechanical` | Проверка канона без модели |
| `check` | Проверка согласованности с ИИ |
| `style check` | Проверка стиля |
| `extract s01` | Извлечение фактов после ручной правки |
| `impact scene:s01` | Последствия изменения сцены |
| `costs` | Расход и длительность вызовов |
| `export --format md` | Экспорт рукописи |

Для экспортирования DOCX и EPUB нужен Pandoc. `--yes` принимает решения по умолчанию, поэтому используйте его только когда действительно хотите автоматическое подтверждение.

## Хранение книг

Каждая книга — отдельный Git-репозиторий с Markdown и YAML. Основные файлы: `book.yaml`, `intent.md`, `structure.yaml`, `timeline.yaml`, `characters/`, `scenes/`, `threads/`, `obligations/`, `style/`, `reports/`. Индекс `.engine/index.sqlite` можно восстановить командой `index`.

## Границы русификации

Перевод интерфейса не меняет идентификаторы схем, маршруты API, команды CLI и названия моделей. Внутренние литературные промпты, демонстрационные рукописи, англоязычные эвристики стиля и внешние ответы моделей не следует считать автоматически переведёнными. Для русского романа задайте язык и правила оформления в замысле книги и приложите русскоязычные образцы стиля. Отдельная полноценная адаптация морфологии, семантического поиска и правил русской пунктуации — задача движка, не только интерфейса.

Лицензия оригинального проекта: [MIT](LICENSE).
