# Настройка Telegram-бота на Cloudflare Workers (быстрый вариант)

Бот `@ipf_psu_mod_bot` работает на **Cloudflare Workers** (отклик ~50–150 мс, без холодного старта, бесплатно до 100 000 запросов в день), а все данные и таблица по-прежнему хранятся в твоей **Google Таблице** через Apps Script.

---

## Шаг 1. Обнови Google Apps Script (для связи с Worker)
1. Открой свою Google Таблицу → **Расширения → Apps Script**.
2. Вставь обновлённый код из `analytics/google-apps-script.gs` и нажми **Сохранить (`Ctrl + S`)**.
3. Нажми **Развёртывание → Управление развёртываниями → карандаш → Версия: `Новая версия` → Развернуть**.
   Скопируй URL вида `https://script.google.com/macros/s/.../exec`.

---

## Шаг 2. Создай Worker в Cloudflare (2 минуты)
1. Зайди на [dash.cloudflare.com](https://dash.cloudflare.com/) → в меню слева выбери **Compute (Workers) → Workers & Pages → Create → Create Worker** (или **Start with Hello World!**).
2. Назови Worker, например `ipf-psu-bot`, и нажми **Deploy**.
3. Нажми **Edit code**, удали стартовый код, вставь всё содержимое файла [`cloudflare/worker.js`](cloudflare/worker.js) и нажми **Deploy** справа сверху.

---

## Шаг 3. Добавь переменные и KV-хранилище
1. Внутри Worker открой **Settings → Variables and Secrets → + Add**:
   - **Type: `Secret`**, Name: `TELEGRAM_BOT_TOKEN`, Value: твой токен от `@BotFather`.
   - **Type: `Text`**, Name: `GAS_URL`, Value: твоя ссылка `https://script.google.com/macros/s/.../exec`.
   *(Необязательно: `ADMIN_USERNAMES` = `gbelg`, `SITE_URL` = `https://valnya9621.github.io/IPF_PSU/` — они уже стоят по умолчанию).*
   Нажми **Deploy / Save**.
2. *(Чтобы админ-чат и шаги не сбрасывались при перезапусках Cloudflare)*:
   - Слева перейди в **Storage & Databases → Workers KV → Create instance**, назови `BOT_KV`.
   - Вернись в свой Worker → **Settings → Bindings → + Add → KV Namespace**:
     - **Variable name:** `BOT_KV`
     - **KV namespace:** выбери созданный `BOT_KV` → **Deploy**.

---

## Шаг 4. Привяжи Telegram к Worker в 1 клик
Открой в браузере ссылку (подставь свой домен Worker и свой токен бота):
```text
https://ipf-psu-bot.<ТВОЙ-ПОДДОМЕН>.workers.dev/setup-webhook?token=<ТВОЙ_ТОКЕН_БОТА>
```
Если всё прошло успешно, браузер покажет `"ok": true` и `url: ".../telegram"`.

Затем:
1. Зайди в `@ipf_psu_mod_bot` со своего аккаунта `@gbelg` и нажми **`/start`** — бот запомнит твой чат и сразу покажет кнопки администратора.
2. Скопируй адрес своего Worker `https://ipf-psu-bot.<ТВОЙ-ПОДДОМЕН>.workers.dev` и скинь его мне (или вставь в `CONFIG.APPS_SCRIPT_URL` в [`js/app.js`](js/app.js)), чтобы и сайт работал через быстрый Worker вместо медленного Apps Script.
