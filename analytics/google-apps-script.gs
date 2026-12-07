/**
 * Google Apps Script для сайта «Навигатор первокурсника ИПФ ПГНИУ»:
 * - Собирает лайки (Likes), аналитику (Events), материалы (Submissions) и баги (BugReports).
 * - Работает как Telegram-бот:
 *   • Любой студент может нажать /start, /lifehack или /bug и отправить материал/баг прямо в боте.
 *   • Админы вводят /admin ipf2026 один раз (без поиска Chat ID!) и получают кнопки
 *     «✅ Одобрить / ❌ Отклонить» и «✅ Пофикшено / ❌ Отклонить».
 *   • Статусы модерации и пофикшенных багов сразу синхронизируются с сайтом.
 */

// ==================== НАСТРОЙКИ ====================
const WEB_APP_URL = "https://script.google.com/macros/s/AKfycbx-H53xxJTApEt-T0R9IGIfBK4KSjfIcLFfUERvNDMBFAVCjkEjE7MadZ2s7gmQeByb/exec";
const SITE_URL = "https://valnya9621.github.io/promt-inginiring/";

const TELEGRAM_BOT_TOKEN = "";    // Вставь токен от @BotFather
const ADMIN_SECRET = "ipf2026";   // Команда для входа админа в боте: /admin ipf2026
const TELEGRAM_ADMIN_CHAT_ID = ""; // Необязательно (теперь админы подключаются командой /admin ipf2026)
// ===================================================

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
  spot: "Совет по столовой / месту",
  glossary: "Термин в словарик",
  template: "Пожелание по шаблону",
  quote: "Цитата"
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

/* ==================== ЧТЕНИЕ ДАННЫХ ДЛЯ САЙТА ==================== */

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

function readSubmissionData(ss) {
  const sheet = ss.getSheetByName(SHEETS.SUBMISSIONS);
  const values = sheet.getDataRange().getValues();
  const approved = [];
  const statuses = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const id = String(row[0] || "").trim();
    const rawStatus = String(row[9] || "pending").trim().toLowerCase();
    const normalized = APPROVED_STATUSES.indexOf(rawStatus) !== -1
      ? "approved"
      : (rawStatus === "rejected" || rawStatus === "отклонено" ? "rejected" : "pending");
    if (id) statuses[id] = normalized;
    if (normalized === "approved") {
      approved.push({
        id: id,
        type: String(row[1] || "lifehack"),
        title: String(row[2] || ""),
        category: String(row[3] || "От студентов"),
        related: String(row[4] || ""),
        content: String(row[5] || ""),
        price: row[6] === "" ? "" : String(row[6]),
        createdAt: String(row[8] || "")
      });
    }
  }
  return { approved: approved, statuses: statuses };
}

function readBugStatuses(ss) {
  const sheet = ss.getSheetByName(SHEETS.BUGS);
  const values = sheet.getDataRange().getValues();
  const statuses = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const id = String(row[0] || "").trim();
    if (!id) continue;
    const rawStatus = String(row[7] || "new").trim().toLowerCase();
    if (rawStatus === "resolved" || rawStatus === "fixed" || rawStatus === "пофикшено" || rawStatus === "исправлено") {
      statuses[id] = "resolved";
    } else if (rawStatus === "rejected" || rawStatus === "отклонено") {
      statuses[id] = "rejected";
    } else {
      statuses[id] = "new";
    }
  }
  return statuses;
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
    const subData = readSubmissionData(ss);
    return jsonResponse({
      ok: true,
      likes: readLikesMap(ss),
      approved: subData.approved,
      submissionStatuses: subData.statuses,
      bugStatuses: readBugStatuses(ss)
    });
  }

  if (action === "likes") {
    return jsonResponse({ ok: true, likes: readLikesMap(ss) });
  }

  return jsonResponse({ ok: true, message: "IPF Analytics & Telegram Bot active" });
}

/* ==================== TELEGRAM API И АДМИНЫ ==================== */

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
 * Запусти эту функцию ОДИН РАЗ в редакторе Apps Script,
 * чтобы привязать Telegram-бота и настроить меню команд.
 */
function setTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error("Сначала вставь токен от @BotFather в TELEGRAM_BOT_TOKEN!");
  }
  const url = "https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/setWebhook?url=" + encodeURIComponent(WEB_APP_URL) + "&drop_pending_updates=true";
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  Logger.log("setWebhook: " + res.getContentText());

  const cmdRes = tgApi("setMyCommands", {
    commands: [
      { command: "start", description: "Главное меню бота" },
      { command: "lifehack", description: "Предложить лайфхак на сайт" },
      { command: "bug", description: "Сообщить о баге на сайте" },
      { command: "stats", description: "Статистика (для админов)" },
      { command: "pending", description: "Заявки на проверке (для админов)" }
    ]
  });
  Logger.log("setMyCommands: " + JSON.stringify(cmdRes));
}

function checkTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) throw new Error("Заполни TELEGRAM_BOT_TOKEN!");
  const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/getWebhookInfo", { muteHttpExceptions: true });
  Logger.log(res.getContentText());
}

function getAdminChatIds() {
  const list = String(TELEGRAM_ADMIN_CHAT_ID || "")
    .split(/[,\s]+/)
    .map(function(s) { return s.trim(); })
    .filter(Boolean);
  try {
    const saved = PropertiesService.getScriptProperties().getProperty("ADMIN_CHATS");
    if (saved) {
      JSON.parse(saved).forEach(function(id) {
        const str = String(id || "").trim();
        if (str && list.indexOf(str) === -1) list.push(str);
      });
    }
  } catch (err) {}
  return list;
}

function addAdminChat(chatId) {
  const id = String(chatId || "").trim();
  if (!id) return;
  const props = PropertiesService.getScriptProperties();
  let current = [];
  try { current = JSON.parse(props.getProperty("ADMIN_CHATS") || "[]"); } catch (err) { current = []; }
  if (current.indexOf(id) === -1) {
    current.push(id);
    props.setProperty("ADMIN_CHATS", JSON.stringify(current));
  }
}

function removeAdminChat(chatId) {
  const id = String(chatId || "").trim();
  const props = PropertiesService.getScriptProperties();
  let current = [];
  try { current = JSON.parse(props.getProperty("ADMIN_CHATS") || "[]"); } catch (err) { current = []; }
  current = current.filter(function(item) { return String(item) !== id; });
  props.setProperty("ADMIN_CHATS", JSON.stringify(current));
}

function isAllowedAdminChat(chatId) {
  return getAdminChatIds().indexOf(String(chatId || "").trim()) !== -1;
}

/* ==================== УВЕДОМЛЕНИЯ АДМИНАМ ==================== */

function notifySubmission(data, targetChatOverride) {
  const targets = targetChatOverride ? [String(targetChatOverride)] : getAdminChatIds();
  if (!TELEGRAM_BOT_TOKEN || !targets.length) return;
  const typeLabel = TYPE_LABELS[data.type] || data.type || "Материал";
  const lines = [
    "💡 <b>Новый материал на проверку</b>",
    "<b>Тип:</b> " + escapeTgHtml(typeLabel),
    data.title ? "<b>Заголовок:</b> " + escapeTgHtml(data.title) : "",
    data.category ? "<b>Категория:</b> " + escapeTgHtml(data.category) : "",
    data.related ? "<b>Преподаватель / место:</b> " + escapeTgHtml(data.related) : "",
    "<b>Описание:</b>\n" + escapeTgHtml(String(data.content || "").slice(0, 1800)),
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
  const targets = getAdminChatIds();
  if (!TELEGRAM_BOT_TOKEN || !targets.length) return;

  const title = data.title || data.kind || "Без названия";
  const htmlLines = [
    "🐞 <b>Новый баг-репорт</b>",
    "<b>Название:</b> " + escapeTgHtml(title),
    "<b>Описание:</b>\n" + escapeTgHtml(String(data.description || "").slice(0, 1800)),
    "<b>Контакт:</b> " + escapeTgHtml(data.contact || "не указан")
  ];

  targets.forEach(function(chatId) {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: htmlLines.join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Пофикшено", callback_data: "bug_done:" + data.id },
          { text: "❌ Отклонить", callback_data: "bug_reject:" + data.id }
        ]]
      }
    });
  });
}

/* ==================== МЕНЮ И КОМАНДЫ БОТА ==================== */

function sendStartMenu(chatId) {
  const isAdmin = isAllowedAdminChat(chatId);
  const keyboard = [
    [
      { text: "💡 Предложить лайфхак", callback_data: "user_lifehack" },
      { text: "🐞 Сообщить о баге", callback_data: "user_bug" }
    ],
    [
      { text: "🌐 Открыть сайт ИПФ", url: SITE_URL }
    ]
  ];
  if (isAdmin) {
    keyboard.push([
      { text: "📊 Статистика", callback_data: "cmd_stats" },
      { text: "📋 На проверке", callback_data: "cmd_pending" }
    ]);
  }

  const roleLine = isAdmin
    ? "\n\n🛡 <b>Режим админа включён</b> — заявки и баги приходят в этот чат."
    : "";

  tgApi("sendMessage", {
    chat_id: chatId,
    text: "👋 <b>Привет! Это бот «Навигатора первокурсника ИПФ ПГНИУ».</b>\n\nВыбери действие ниже — можешь сразу предложить лайфхак для первокурсников или сообщить о баге на сайте." + roleLine,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard }
  });
}

function setUserStep(chatId, step) {
  try {
    const cache = CacheService.getScriptCache();
    if (step) cache.put("tg_step_" + chatId, step, 600);
    else cache.remove("tg_step_" + chatId);
  } catch (err) {}
}

function getUserStep(chatId) {
  try {
    return CacheService.getScriptCache().get("tg_step_" + chatId);
  } catch (err) {
    return null;
  }
}

function saveSubmissionRecord(ss, payload) {
  const sheet = ss.getSheetByName(SHEETS.SUBMISSIONS);
  sheet.appendRow([
    payload.id || "",
    payload.type || "lifehack",
    payload.title || "",
    payload.category || "От студентов",
    payload.related || "",
    payload.content || "",
    "",
    payload.contact || "",
    payload.createdAt || new Date().toISOString(),
    payload.status || "pending"
  ]);
}

function saveBugRecord(ss, payload) {
  const sheet = ss.getSheetByName(SHEETS.BUGS);
  sheet.appendRow([
    payload.id || "",
    payload.title || payload.kind || "Баг с сайта",
    payload.section || "Сайт",
    payload.description || "",
    payload.contact || "",
    "",
    payload.createdAt || new Date().toISOString(),
    payload.status || "new"
  ]);
}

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
    if (st === "resolved" || st === "fixed" || st === "пофикшено") bugResolved++;
    else if (st !== "rejected") bugNew++;
  }

  return [
    "📊 <b>Статистика сайта ИПФ ПГНИУ</b>",
    "❤️ Всего лайков: <b>" + totalLikes + "</b>",
    "👀 Переходов и скачиваний: <b>" + eventsCount + "</b>",
    "💡 Материалы: <b>" + subApproved + "</b> одобрено, <b>" + subPending + "</b> ждут проверки",
    "🐞 Баги: <b>" + bugNew + "</b> в работе, <b>" + bugResolved + "</b> пофикшено"
  ].join("\n");
}

function sendPendingList(chatId, ss) {
  const rows = ss.getSheetByName(SHEETS.SUBMISSIONS).getDataRange().getValues();
  let sent = 0;
  for (let i = rows.length - 1; i >= 1 && sent < 5; i--) {
    const r = rows[i];
    const st = String(r[9] || "").trim().toLowerCase();
    if (st === "pending" || st === "") {
      notifySubmission({
        id: r[0], type: r[1], title: r[2], category: r[3],
        related: r[4], content: r[5], contact: r[7]
      }, chatId);
      sent++;
    }
  }
  if (!sent) {
    tgApi("sendMessage", { chat_id: chatId, text: "✅ Новых материалов на проверке нет." });
  }
}

function handleTelegramCallback(cb, ss) {
  const chatId = cb && cb.message && cb.message.chat && cb.message.chat.id;
  const rawData = String(cb.data || "");

  if (rawData === "user_lifehack") {
    setUserStep(chatId, "lifehack");
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "💡 Напиши свой лайфхак одним сообщением (можно с заголовком в первой строке) — я сразу передам его админам на проверку.",
      reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
    });
    return;
  }

  if (rawData === "user_bug") {
    setUserStep(chatId, "bug");
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "🐞 Опиши баг одним сообщением (что именно не работает и в каком разделе) — я сразу отправлю его разработчикам.",
      reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
    });
    return;
  }

  if (rawData === "user_cancel") {
    setUserStep(chatId, null);
    tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Отменено" });
    sendStartMenu(chatId);
    return;
  }

  if (!isAllowedAdminChat(chatId)) {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Эта кнопка только для админов.", show_alert: true });
    return;
  }

  if (rawData === "cmd_stats") {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    tgApi("sendMessage", { chat_id: chatId, text: buildTelegramStats(ss), parse_mode: "HTML" });
    return;
  }

  if (rawData === "cmd_pending") {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    sendPendingList(chatId, ss);
    return;
  }

  const sep = rawData.indexOf(":");
  if (sep === -1) return;
  const action = rawData.slice(0, sep);
  const targetId = rawData.slice(sep + 1);
  const adminName = (cb.from && cb.from.username) ? ("@" + cb.from.username) : ((cb.from && cb.from.first_name) || "админ");

  let statusTag = "";
  let popupText = "";

  if (action === "approve") {
    const ok = updateRowStatusById(ss, SHEETS.SUBMISSIONS, 0, 9, targetId, "approved");
    statusTag = ok ? "✅ <b>ОДОБРЕНО И ОПУБЛИКОВАНО</b>" : "⚠️ Запись не найдена";
    popupText = ok ? "Одобрено и появилось на сайте!" : "Запись не найдена";
  } else if (action === "reject") {
    const ok = updateRowStatusById(ss, SHEETS.SUBMISSIONS, 0, 9, targetId, "rejected");
    statusTag = ok ? "❌ <b>ОТКЛОНЕНО</b>" : "⚠️ Запись не найдена";
    popupText = ok ? "Отклонено" : "Запись не найдена";
  } else if (action === "bug_done") {
    const ok = updateRowStatusById(ss, SHEETS.BUGS, 0, 7, targetId, "resolved");
    statusTag = ok ? "✅ <b>ПОФИКШЕНО</b>" : "⚠️ Баг не найден";
    popupText = ok ? "Отмечено как пофикшено!" : "Запись не найдена";
  } else if (action === "bug_reject") {
    const ok = updateRowStatusById(ss, SHEETS.BUGS, 0, 7, targetId, "rejected");
    statusTag = ok ? "❌ <b>ОТКЛОНЕНО</b>" : "⚠️ Баг не найден";
    popupText = ok ? "Баг отклонён" : "Запись не найдена";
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

function submitFromTelegram(ss, msg, kind, rawContent) {
  const content = String(rawContent || "").trim();
  const chatId = msg.chat.id;
  const sender = (msg.from && msg.from.username) ? ("@" + msg.from.username) : ((msg.from && msg.from.first_name) || "Telegram");
  const now = new Date().toISOString();
  const lines = content.split(/\r?\n/);
  const shortTitle = lines[0].slice(0, 80);

  if (kind === "lifehack") {
    const payload = {
      id: "tg-" + new Date().getTime(),
      type: "lifehack",
      title: lines.length > 1 ? shortTitle : ("Совет от студента (" + sender + ")"),
      category: "От студентов",
      related: "",
      content: lines.length > 1 ? lines.slice(1).join("\n").trim() : content,
      contact: sender,
      createdAt: now,
      status: "pending"
    };
    saveSubmissionRecord(ss, payload);
    notifySubmission(payload);
    tgApi("sendMessage", { chat_id: chatId, text: "✅ Лайфхак отправлен админам на проверку! Спасибо 🙌" });
  } else if (kind === "bug") {
    const payload = {
      id: "tgbug-" + new Date().getTime(),
      title: shortTitle,
      section: "Telegram-бот",
      description: content,
      contact: sender,
      createdAt: now,
      status: "new"
    };
    saveBugRecord(ss, payload);
    notifyBug(payload);
    tgApi("sendMessage", { chat_id: chatId, text: "✅ Баг-репорт передан разработчикам! Спасибо за помощь 🐞" });
  }
}

function handleTelegramMessage(msg, ss) {
  const chatId = msg && msg.chat && msg.chat.id;
  const text = String((msg && msg.text) || "").trim();
  const cmd = text.toLowerCase();
  if (!chatId || !text) return;

  if (cmd.indexOf("/start") === 0 || cmd.indexOf("/menu") === 0) {
    setUserStep(chatId, null);
    sendStartMenu(chatId);
    return;
  }

  // Вход админа одной командой: /admin ipf2026
  if (cmd.indexOf("/admin_off") === 0) {
    removeAdminChat(chatId);
    tgApi("sendMessage", { chat_id: chatId, text: "Режим админа отключён для этого чата." });
    return;
  }
  if (cmd.indexOf("/admin") === 0) {
    const secret = text.replace(/^\/admin(?:@\S+)?\s*/i, "").trim();
    if (secret === ADMIN_SECRET) {
      addAdminChat(chatId);
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "✅ Готово! Этот чат теперь админский — сюда будут приходить лайфхаки и баги на проверку.\n\nНажми /start, чтобы открыть панель админа."
      });
    } else {
      tgApi("sendMessage", { chat_id: chatId, text: "❌ Неверный пароль. Напиши: <code>/admin " + escapeTgHtml(ADMIN_SECRET) + "</code>", parse_mode: "HTML" });
    }
    return;
  }

  // Команда /lifehack [текст]
  if (cmd.indexOf("/lifehack") === 0) {
    const rest = text.replace(/^\/lifehack(?:@\S+)?\s*/i, "").trim();
    if (rest) {
      submitFromTelegram(ss || SpreadsheetApp.getActiveSpreadsheet(), msg, "lifehack", rest);
    } else {
      setUserStep(chatId, "lifehack");
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "💡 Напиши свой лайфхак следующим сообщением:",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
      });
    }
    return;
  }

  // Команда /bug [текст]
  if (cmd.indexOf("/bug") === 0) {
    const rest = text.replace(/^\/bug(?:@\S+)?\s*/i, "").trim();
    if (rest) {
      submitFromTelegram(ss || SpreadsheetApp.getActiveSpreadsheet(), msg, "bug", rest);
    } else {
      setUserStep(chatId, "bug");
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "🐞 Опиши баг следующим сообщением:",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
      });
    }
    return;
  }

  // Админ-команды
  if (cmd.indexOf("/stats") === 0) {
    if (!isAllowedAdminChat(chatId)) {
      tgApi("sendMessage", { chat_id: chatId, text: "⛔ Команда только для админов. Если ты админ, введи <code>/admin " + escapeTgHtml(ADMIN_SECRET) + "</code>", parse_mode: "HTML" });
      return;
    }
    tgApi("sendMessage", { chat_id: chatId, text: buildTelegramStats(ss || SpreadsheetApp.getActiveSpreadsheet()), parse_mode: "HTML" });
    return;
  }

  if (cmd.indexOf("/pending") === 0) {
    if (!isAllowedAdminChat(chatId)) {
      tgApi("sendMessage", { chat_id: chatId, text: "⛔ Команда только для админов. Если ты админ, введи <code>/admin " + escapeTgHtml(ADMIN_SECRET) + "</code>", parse_mode: "HTML" });
      return;
    }
    sendPendingList(chatId, ss || SpreadsheetApp.getActiveSpreadsheet());
    return;
  }

  // Если пользователь нажал кнопку и прислал текст следом
  const step = getUserStep(chatId);
  if (step === "lifehack" || step === "bug") {
    setUserStep(chatId, null);
    submitFromTelegram(ss || SpreadsheetApp.getActiveSpreadsheet(), msg, step, text);
    return;
  }

  // Обычное сообщение в личке -> показываем меню
  if (msg.chat.type === "private") {
    sendStartMenu(chatId);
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

  // Дедупликация входящих обновлений Telegram
  if (data.update_id !== undefined && isDuplicateCacheKey("tg_upd_" + data.update_id, 21600)) {
    return jsonResponse({ ok: true, duplicate: true });
  }

  // Быстрый ответ на /start без открытия таблицы
  if (data.message && data.message.text) {
    const cmd = String(data.message.text).trim().toLowerCase();
    if (cmd.indexOf("/start") === 0 || cmd.indexOf("/menu") === 0) {
      handleTelegramMessage(data.message, null);
      return jsonResponse({ ok: true });
    }
  }

  // Дедупликация заявок и баг-репортов с сайта по id
  if (data.id && ((data.type && data.content) || (data.kind && data.description) || (data.title && data.description))) {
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

    // 1. Обновления Telegram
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

    // 4. Предложенные материалы с сайта
    if (data.type && data.content) {
      saveSubmissionRecord(ss, data);
      notifySubmission(data);
      return jsonResponse({ ok: true });
    }

    // 5. Баг-репорты с сайта
    if ((data.title || data.kind) && data.description) {
      saveBugRecord(ss, data);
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
