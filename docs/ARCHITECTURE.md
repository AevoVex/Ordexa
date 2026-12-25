# Архитектура Ordexa

Ordexa развивается как модульный монолит на TypeScript. В MVP бот на grammY работает внутри приложения NestJS. Telegram и REST API обращаются к одним и тем же прикладным сервисам. Бизнес-логика задач, назначений, бэклога и отчётов независима от Telegram. DTO, схемы Zod и общие типы размещаются в `packages/contracts`, чтобы будущий Mini App мог использовать те же контракты API.

`TelegramModule` запускает long polling вместе с NestJS и принимает обновления из настроенного Telegram-форума. Маршрутизация сообщений по темам и обработка inline-кнопок находятся в этом модуле.

`TasksModule` предоставляет общий сервис для Telegram и REST, включая исполнителей, комментарии и бэклог. Задачи имеют внутренний UUID и короткий числовой номер для команд и API. Исполнители идентифицируются по Telegram ID. Повторная доставка Telegram-сообщения не создаёт дубликат задачи или комментария.

## Стек

| Компонент | Технология | Этап |
| --- | --- | --- |
| Язык | TypeScript | MVP и последующие этапы |
| Backend | NestJS | MVP |
| Telegram Bot | grammY | MVP |
| База данных | PostgreSQL | MVP |
| ORM и миграции | Prisma | MVP |
| Планировщик отчётов | `@nestjs/schedule` | MVP |
| Валидация | Zod | MVP |
| API | REST, OpenAPI и Swagger UI | MVP |
| Монорепозиторий | pnpm Workspaces и Turborepo | MVP |
| Тестирование | Vitest | MVP |
| Развёртывание | Docker Compose | MVP |
| CI/CD | GitHub Actions | MVP |
| Очереди фоновых задач | BullMQ и Redis | После MVP, при необходимости |
| Mini App | Next.js App Router | После MVP |
| UI | Tailwind CSS и shadcn/ui | После MVP |
| Авторизация Mini App | Telegram InitData | После MVP |

## Целевая структура монорепозитория

```text
Ordexa/
├── apps/
│   ├── api/                 # NestJS и Telegram-бот
│   └── web/                 # Будущий Next.js Mini App
├── packages/
│   ├── database/            # Схема Prisma и миграции
│   ├── contracts/           # DTO, схемы Zod и общие типы
│   ├── config/              # Общие конфигурации
│   └── ui/                  # Будущие общие UI-компоненты
├── docs/
│   ├── ARCHITECTURE.md
│   ├── BACKLOG.md
│   └── REQUIREMENTS.md
├── .github/workflows/
├── docker-compose.yml
├── pnpm-workspace.yaml
├── turbo.json
├── .env.example
└── README.md
```

## Модули NestJS

| Модуль | Ответственность |
| --- | --- |
| `TelegramModule` | Сообщения, inline-кнопки и темы Telegram-форума |
| `TasksModule` | Создание и изменение задач, статусы и комментарии |
| `AssignmentsModule` | Назначение исполнителей |
| `BacklogModule` | Планирование будущих работ |
| `ReportsModule` | Формирование дневных, недельных и месячных отчётов |
| `SchedulerModule` | Запуск автоматической публикации отчётов по расписанию |
| `UsersModule` | Учёт сотрудников |
| `AuthModule` | Авторизация и права доступа |
| `AttachmentsModule` | Работа с фотографиями и документами |
| `AuditModule` | История изменений |
| `ParserModule` | Распознавание задач из сообщений |
| `SettingsModule` | Настройки форума и отчётности |
| `PrismaModule` | Доступ NestJS к базе данных через Prisma |

## Статусы задач

Модель Prisma использует следующие статусы. Бэклог хранится как статус задачи, а участник форума может выбрать любой из этих статусов.

```prisma
enum TaskStatus {
  BACKLOG
  TODO
  IN_PROGRESS
  BLOCKED
  REVIEW
  DONE
  CANCELLED
}
```
