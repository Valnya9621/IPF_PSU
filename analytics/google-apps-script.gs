/**
 * Google Apps Script для сайта «Навигатор первокурсника ИПФ ПГНИУ»:
 * 1) Собирает общие лайки (лист Likes), статистику посещений (Events),
 *    предложенные лайфхаки/цитаты/места (Submissions) и баг-репорты (BugReports).
 * 2) Работает как Telegram-бот для админов: отправляет новые лайфхаки и баги
 *    в Telegram с кнопками «✅ Одобрить», «❌ Отклонить», «✅ Исправлено».
 *
 * Подробная инструкция по созданию и запуску бота — в файле TELEGRAM_BOT_GUIDE.md.
 */

// ==================== НАСТРОЙКИ (заполни перед развёртыванием) ====================
const WEB_APP_URL = "https://script.google.com/macros/s/AKfycbx-H53xxJTApEt-T0R9IGIfBK4KSjfIcLFfUERvNDMBFAVCjkEjE7MadZ2s7gmQeByb/exec";

const TELEGRAM_BOT_TOKEN = "";      // Токен бота от @BotFather, например: "1234567890:AAF..."
const TELEGRAM_ADMIN_CHAT_ID = "";  // ID личного чата или группы админов (узнать командой /id у бота)
const TELEGRAM_BUGS_CHAT_ID = "";   // Необязательно: отдельный чат/группа только для баг-репортов (если пусто — идут в ADMIN_CHAT_ID)
const BUG_NOTIFY_EMAIL = "";        // Необязательно: email для дублирования баг-репортов
// ==================================================================================

const SHEETS = {
  LIKES: "Likes",
  EVENTS: "Events",
  SUBMISSIONS: "Submissions",
  BUGS: "BugReports",
  SUMMARY: "Summary"
};

const APPROVED_STATUSES = ["approved", "published", "одобрено", "да", "ok"];

const TYPE_LABELS = {
  lifehack: "Лайфхак",
  teacherTip: "Совет по преподавателю",
  quote: "Цитата дня",
  spot: "Место / блюдо",
  glossary: "Термин в словарик",
  template: "Шаблон / пожелание"
};

function getOrCreateSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (headers && headers.length) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateSheet(ss, SHEETS.LIKES, ["key", "count", "updatedAt"]);
  getOrCreateSheet(ss, SHEETS.EVENTS, ["timestamp", "event", "tab", "label", "paramsJson", "viewport"]);
  getOrCreateSheet(ss, SHEETS.SUBMISSIONS, ["id", "type", "title", "category", "related", "content", "price", "contact", "createdAt", "status"]);
  getOrCreateSheet(ss, SHEETS.BUGS, ["id", "kind", "section", "description", "contact", "technicalContext", "createdAt", "status"]);

  const summary = getOrCreateSheet(ss, SHEETS.SUMMARY, ["Метрика", "Значение"]);
  if (summary.getLastRow() < 2) {
    summary.getRange(2, 1, 4, 2).setValues([
      ["Всего лайков (сумма)", "=SUM(Likes!B2:B)"],
      ["Всего событий на сайте", "=COUNTA(Events!A2:A)"],
      ["Предложено материалов", "=COUNTA(Submissions!A2:A)"],
      ["Баг-репортов получено", "=COUNTA(BugReports!A2:A)"]
    ]);
  }
}

/* ==================== ЧТЕНИЕ ДЛЯ САЙТА ==================== */

function readLikesMap(ss) {
  const sheet = ss.getSheetByName(SHEETS.LIKES);
  const values = sheet.getDataRange().getValues();
  const likes = {};
  for (let i = 1; i < values.length; i++) {
    const key = String(values[i][0] || "").trim();
    if (key) likes[key] = Math.max(0, Number(values[i][1] || 0));
  }
  return likes;
}

function readApprovedSubmissions(ss) {
  const sheet = ss.getSheetByName(SHEETS.SUBMISSIONS);
  const values = sheet.getDataRange().getValues();
  const approved = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const status = String(row[9] || "").trim().toLowerCase();
    if (APPROVED_STATUSES.indexOf(status) === -1) continue;
    approved.push({
      id: String(row[0] || ""),
      type: String(row[1] || "lifehack"),
      title: String(row[2] || ""),
      category: String(row[3] || "От студентов"),
      related: String(row[4] || ""),
      content: String(row[5] || ""),
      price: row[6] === "" ? "" : String(row[6]),
      createdAt: String(row[8] || "")
    });
  }
  return approved;
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  setupSpreadsheet();
  const action = (e && e.parameter && e.parameter.action) || "public";
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  if (action === "public") {
    return jsonResponse({
      ok: true,
      likes: readLikesMap(ss),
      approved: readApprovedSubmissions(ss)
    });
  }

  if (action === "likes") {
    return jsonResponse({ ok: true, likes: readLikesMap(ss) });
  }

  return jsonResponse({ ok: true, message: "IPF Analytics & Telegram Bot endpoint active" });
}

/* ==================== TELEGRAM API HELPERS ==================== */

function escapeTgHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function tgApi(method, payload) {
  if (!TELEGRAM_BOT_TOKEN) return null;
  try {
    const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/" + method, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    return JSON.parse(res.getContentText());
  } catch (err) {
    console.error("Telegram API error (" + method + "):", err);
    return null;
  }
}

/**
 * Запусти эту функцию ОДИН РАЗ вручную в редакторе Apps Script (кнопка «Выполнить»),
 * чтобы привязать Telegram-бота к твоему скрипту.
 */
function setTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error("Сначала вставь токен от @BotFather в TELEGRAM_BOT_TOKEN!");
  }
  const url = "https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/setWebhook?url=" + encodeURIComponent(WEB_APP_URL) + "&drop_pending_updates=true";
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  Logger.log(res.getContentText());
}

/**
 * Проверяет текущий привязанный URL и возможные ошибки Telegram webhook.
 */
function checkTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error("Сначала вставь токен от @BotFather в TELEGRAM_BOT_TOKEN!");
  }
  const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/getWebhookInfo", { muteHttpExceptions: true });
  Logger.log(res.getContentText());
}

/**
 * Отвязывает webhook (если понадобится).
 */
function deleteTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) return;
  const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/deleteWebhook", { muteHttpExceptions: true });
  Logger.log(res.getContentText());
}

function getChatIdList(rawValue) {
  return String(rawValue || "")
    .split(/[,\s]+/)
    .map(function(s) { return s.trim(); })
    .filter(Boolean);
}

function isAllowedAdminChat(chatId) {
  const id = String(chatId || "").trim();
  const allowed = getChatIdList(TELEGRAM_ADMIN_CHAT_ID).concat(getChatIdList(TELEGRAM_BUGS_CHAT_ID));
  return allowed.indexOf(id) !== -1;
}

/* ==================== УВЕДОМЛЕНИЯ С САЙТА В TELEGRAM ==================== */

function notifySubmission(data, targetChatOverride) {
  const targets = targetChatOverride ? [String(targetChatOverride)] : getChatIdList(TELEGRAM_ADMIN_CHAT_ID);
  if (!TELEGRAM_BOT_TOKEN || !targets.length) return;
  const typeLabel = TYPE_LABELS[data.type] || data.type || "Материал";
  const lines = [
    "📝 <b>Новый материал на проверку</b>",
    "<b>Тип:</b> " + escapeTgHtml(typeLabel),
    "<b>Заголовок:</b> " + escapeTgHtml(data.title || ""),
    data.category ? "<b>Категория:</b> " + escapeTgHtml(data.category) : "",
    data.related ? "<b>Преподаватель / предмет:</b> " + escapeTgHtml(data.related) : "",
    "<b>Текст:</b>\n" + escapeTgHtml(String(data.content || "").slice(0, 1800)),
    data.price ? "<b>Цена:</b> " + escapeTgHtml(data.price) + " ₽" : "",
    data.contact ? "<b>Контакт:</b> " + escapeTgHtml(data.contact) : ""
  ].filter(Boolean);

  targets.forEach(function(chatId) {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Одобрить", callback_data: "approve:" + data.id },
          { text: "❌ Отклонить", callback_data: "reject:" + data.id }
        ]]
      }
    });
  });
}

function notifyBug(data) {
  const targets = getChatIdList(TELEGRAM_BUGS_CHAT_ID);
  const finalTargets = targets.length ? targets : getChatIdList(TELEGRAM_ADMIN_CHAT_ID);
  const plainText = [
    "🐞 Новый баг-репорт (ИПФ ПГНИУ)",
    "Тип: " + (data.kind || ""),
    "Раздел: " + (data.section || ""),
    "Описание: " + (data.description || ""),
    "Контакт: " + (data.contact || "не указан")
  ].join("\n");

  if (BUG_NOTIFY_EMAIL) {
    try {
      MailApp.sendEmail(BUG_NOTIFY_EMAIL, "[ИПФ ПГНИУ] Баг-репорт: " + (data.section || ""), plainText);
    } catch (err) {}
  }

  if (!TELEGRAM_BOT_TOKEN || !finalTargets.length) return;

  const htmlLines = [
    "🐞 <b>Новый баг-репорт</b>",
    "<b>Тип:</b> " + escapeTgHtml(data.kind || ""),
    "<b>Раздел:</b> " + escapeTgHtml(data.section || ""),
    "<b>Описание:</b>\n" + escapeTgHtml(String(data.description || "").slice(0, 1800)),
    "<b>Контакт:</b> " + escapeTgHtml(data.contact || "не указан")
  ];

  finalTargets.forEach(function(chatId) {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: htmlLines.join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Исправлено", callback_data: "bug_done:" + data.id }
        ]]
      }
    });
  });
}

/* ==================== ОБРАБОТКА КОМАНД И КНОПОК В TELEGRAM ==================== */

function updateRowStatusById(ss, sheetName, idColIndex, statusColIndex, targetId, newStatus) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return false;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][idColIndex] || "").trim() === String(targetId || "").trim()) {
      sheet.getRange(i + 1, statusColIndex + 1).setValue(newStatus);
      return true;
    }
  }
  return false;
}

function handleTelegramCallback(cb, ss) {
  const chatId = cb && cb.message && cb.message.chat && cb.message.chat.id;
  if (!isAllowedAdminChat(chatId)) {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Нет прав администратора для этого чата.", show_alert: true });
    return;
  }

  const rawData = String(cb.data || "");
  const sep = rawData.indexOf(":");
  if (sep === -1) return;
  const action = rawData.slice(0, sep);
  const targetId = rawData.slice(sep + 1);
  const adminName = (cb.from && cb.from.username) ? ("@" + cb.from.username) : ((cb.from && cb.from.first_name) || "админ");

  let statusTag = "";
  let popupText = "";

  if (action === "approve") {
    const ok = updateRowStatusById(ss, SHEETS.SUBMISSIONS, 0, 9, targetId, "approved");
    statusTag = ok ? "✅ <b>ОДОБРЕНО</b>" : "⚠️ Запись не найдена в таблице";
    popupText = ok ? "Одобрено и опубликовано на сайте!" : "Запись не найдена";
  } else if (action === "reject") {
    const ok = updateRowStatusById(ss, SHEETS.SUBMISSIONS, 0, 9, targetId, "rejected");
    statusTag = ok ? "❌ <b>ОТКЛОНЕНО</b>" : "⚠️ Запись не найдена в таблице";
    popupText = ok ? "Материал отклонён" : "Запись не найдена";
  } else if (action === "bug_done") {
    const ok = updateRowStatusById(ss, SHEETS.BUGS, 0, 7, targetId, "resolved");
    statusTag = ok ? "✅ <b>ИСПРАВЛЕНО</b>" : "⚠️ Баг не найден в таблице";
    popupText = ok ? "Отмечено как исправленное" : "Запись не найдена";
  }

  tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: popupText, show_alert: false });

  if (cb.message && statusTag) {
    const originalText = escapeTgHtml(cb.message.text || "");
    tgApi("editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text: originalText + "\n\n" + statusTag + " (" + escapeTgHtml(adminName) + ")",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [] }
    });
  }
}

function buildTelegramStats(ss) {
  const likesRows = ss.getSheetByName(SHEETS.LIKES).getDataRange().getValues();
  let totalLikes = 0;
  for (let i = 1; i < likesRows.length; i++) totalLikes += Math.max(0, Number(likesRows[i][1] || 0));

  const eventsCount = Math.max(0, ss.getSheetByName(SHEETS.EVENTS).getLastRow() - 1);

  const subRows = ss.getSheetByName(SHEETS.SUBMISSIONS).getDataRange().getValues();
  let subPending = 0, subApproved = 0;
  for (let i = 1; i < subRows.length; i++) {
    const st = String(subRows[i][9] || "").trim().toLowerCase();
    if (APPROVED_STATUSES.indexOf(st) !== -1) subApproved++;
    else if (st === "pending" || st === "") subPending++;
  }

  const bugRows = ss.getSheetByName(SHEETS.BUGS).getDataRange().getValues();
  let bugNew = 0, bugResolved = 0;
  for (let i = 1; i < bugRows.length; i++) {
    const st = String(bugRows[i][7] || "").trim().toLowerCase();
    if (st === "resolved") bugResolved++;
    else bugNew++;
  }

  return [
    "📊 <b>Статистика сайта ИПФ ПГНИУ</b>",
    "❤️ Всего лайков: <b>" + totalLikes + "</b>",
    "👀 Событий (переходы/скачивания): <b>" + eventsCount + "</b>",
    "📝 Материалы: <b>" + subApproved + "</b> одобрено, <b>" + subPending + "</b> на проверке",
    "🐞 Баг-репорты: <b>" + bugNew + "</b> открытых, <b>" + bugResolved + "</b> исправлено"
  ].join("\n");
}

function handleTelegramMessage(msg, ss) {
  const chatId = msg && msg.chat && msg.chat.id;
  const text = String((msg && msg.text) || "").trim();
  const cmd = text.toLowerCase();
  if (!chatId || !cmd) return;

  if (cmd.indexOf("/start") === 0 || cmd.indexOf("/id") === 0) {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "👋 Бот модерации «Навигатор первокурсника ИПФ ПГНИУ».\n\nВаш <b>Chat ID</b>: <code>" + escapeTgHtml(String(chatId)) + "</code>\n\nСкопируй это число в <code>TELEGRAM_ADMIN_CHAT_ID</code> (или <code>TELEGRAM_BUGS_CHAT_ID</code>) в Apps Script.\nКоманды для админов: /stats, /pending",
      parse_mode: "HTML"
    });
    return;
  }

  const isAdminCmd = cmd.indexOf("/stats") === 0 || cmd.indexOf("/pending") === 0;
  if (!isAllowedAdminChat(chatId)) {
    if (isAdminCmd) {
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "⛔ Чат <code>" + escapeTgHtml(String(chatId)) + "</code> не прописан в <code>TELEGRAM_ADMIN_CHAT_ID</code> в Apps Script (или после правки кода забыли нажать «Новая версия» при развёртывании).",
        parse_mode: "HTML"
      });
    }
    return;
  }

  const book = ss || SpreadsheetApp.getActiveSpreadsheet();

  if (cmd.indexOf("/stats") === 0) {
    tgApi("sendMessage", { chat_id: chatId, text: buildTelegramStats(book), parse_mode: "HTML" });
    return;
  }

  if (cmd.indexOf("/pending") === 0) {
    const rows = book.getSheetByName(SHEETS.SUBMISSIONS).getDataRange().getValues();
    let sent = 0;
    for (let i = rows.length - 1; i >= 1 && sent < 5; i--) {
      const r = rows[i];
      const st = String(r[9] || "").trim().toLowerCase();
      if (st === "pending" || st === "") {
        notifySubmission({
          id: r[0], type: r[1], title: r[2], category: r[3],
          related: r[4], content: r[5], price: r[6], contact: r[7]
        }, chatId);
        sent++;
      }
    }
    if (!sent) {
      tgApi("sendMessage", { chat_id: chatId, text: "✅ Новых материалов на проверке нет." });
    }
  }
}

/* ==================== ТОЧКА ВХОДА POST (САЙТ + TELEGRAM) ==================== */

function isDuplicateCacheKey(cacheKey, ttlSeconds) {
  if (!cacheKey) return false;
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get(cacheKey)) return true;
    cache.put(cacheKey, "1", ttlSeconds || 3600);
  } catch (err) {}
  return false;
}

function doPost(e) {
  let data = {};
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    data = JSON.parse(raw);
  } catch (parseErr) {
    return jsonResponse({ ok: false, error: "Invalid JSON" });
  }

  // Дедупликация входящих обновлений Telegram по update_id (защита от повторных доставок)
  if (data.update_id !== undefined && isDuplicateCacheKey("tg_upd_" + data.update_id, 21600)) {
    return jsonResponse({ ok: true, duplicate: true });
  }

  // Быстрый ответ на /start и /id без блокировки таблицы
  if (data.message && data.message.text) {
    const msgText = String(data.message.text).trim();
    if (msgText.indexOf("/start") === 0 || msgText.indexOf("/id") === 0) {
      handleTelegramMessage(data.message, null);
      return jsonResponse({ ok: true });
    }
  }

  // Дедупликация заявок и баг-репортов с сайта по id
  if (data.id && ((data.type && data.title) || (data.kind && data.description))) {
    if (isDuplicateCacheKey("web_id_" + data.id, 3600)) {
      return jsonResponse({ ok: true, duplicate: true });
    }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    setupSpreadsheet();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const now = new Date().toISOString();

    // 1. Входящие обновления от Telegram (кнопки и команды админов)
    if (data.callback_query) {
      handleTelegramCallback(data.callback_query, ss);
      return jsonResponse({ ok: true });
    }
    if (data.message) {
      handleTelegramMessage(data.message, ss);
      return jsonResponse({ ok: true });
    }

    // 2. Лайки с сайта
    if (data.action === "like" && data.key) {
      const sheet = ss.getSheetByName(SHEETS.LIKES);
      const rows = sheet.getDataRange().getValues();
      const key = String(data.key).trim();
      const delta = Number(data.delta) >= 0 ? 1 : -1;
      let foundRow = -1;
      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === key) {
          foundRow = i + 1;
          break;
        }
      }
      let nextCount = Math.max(0, delta);
      if (foundRow > 0) {
        const current = Number(rows[foundRow - 1][1] || 0);
        nextCount = Math.max(0, current + delta);
        sheet.getRange(foundRow, 2, 1, 2).setValues([[nextCount, now]]);
      } else {
        sheet.appendRow([key, nextCount, now]);
      }
      return jsonResponse({ ok: true, key, count: nextCount });
    }

    // 3. События аналитики
    if (data.action === "event" || data.event) {
      const sheet = ss.getSheetByName(SHEETS.EVENTS);
      const params = data.params || {};
      sheet.appendRow([
        data.timestamp || now,
        data.event || "",
        data.tab || "",
        params.label || params.id || params.category || "",
        JSON.stringify(params),
        data.viewport || ""
      ]);
      return jsonResponse({ ok: true });
    }

    // 4. Предложенные лайфхаки / цитаты / места / термины -> Таблица + кнопка в Telegram
    if (data.type && data.title && data.content) {
      const sheet = ss.getSheetByName(SHEETS.SUBMISSIONS);
      sheet.appendRow([
        data.id || "",
        data.type || "",
        data.title || "",
        data.category || "",
        data.related || "",
        data.content || "",
        data.price || "",
        data.contact || "",
        data.createdAt || now,
        data.status || "pending"
      ]);
      notifySubmission(data);
      return jsonResponse({ ok: true });
    }

    // 5. Баг-репорты -> Таблица + сообщение в Telegram
    if (data.kind && data.description) {
      const sheet = ss.getSheetByName(SHEETS.BUGS);
      sheet.appendRow([
        data.id || "",
        data.kind || "",
        data.section || "",
        data.description || "",
        data.contact || "",
        data.technicalContext || "",
        data.createdAt || now,
        data.status || "new"
      ]);
      notifyBug(data);
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: "Unknown payload" });
  } catch (err) {
    console.error("doPost error:", err);
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
