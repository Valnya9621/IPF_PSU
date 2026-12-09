/**
 * Google Apps Script для сайта «Навигатор первокурсника ИПФ ПГНИУ»:
 * - Собирает общую статистику со всех устройств (Likes, Events, Submissions, BugReports)
 *   и отдаёт её сайту в ?action=public.
 * - Работает как Telegram-бот:
 *   • Любой студент (с любого аккаунта) может нажать /start, /lifehack или /bug и отправить материал/баг.
 *   • Админ (@gbelg) определяется автоматически по Telegram username без ввода паролей:
 *     нажми /start в боте со своего аккаунта @gbelg один раз, чтобы бот запомнил твой чат
 *     и присылал туда заявки и баги с кнопками «✅ Одобрить / ❌ Отклонить» и «✅ Пофикшено / ❌ Отклонить».
 *   • Статусы модерации и пофикшенных багов сразу синхронизируются с сайтом.
 */

// ==================== НАСТРОЙКИ ====================
const WEB_APP_URL = "https://script.google.com/macros/s/AKfycbx-H53xxJTApEt-T0R9IGIfBK4KSjfIcLFfUERvNDMBFAVCjkEjE7MadZ2s7gmQeByb/exec";
const SITE_URL = "https://valnya9621.github.io/IPF_PSU/";

const TELEGRAM_BOT_TOKEN = "";     // Вставь токен от @BotFather
const ADMIN_USERNAMES = ["gbelg"]; // Админы по Telegram username (без @)
const TELEGRAM_ADMIN_CHAT_ID = ""; // Необязательно: ID группы, если захочешь подключить общий чат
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

const SHEET_HEADERS = {
  Likes: ["key", "count", "updatedAt"],
  Events: ["timestamp", "event", "tab", "label", "paramsJson", "viewport"],
  Submissions: ["id", "type", "title", "category", "related", "content", "price", "contact", "createdAt", "status"],
  BugReports: ["id", "kind", "section", "description", "contact", "technicalContext", "createdAt", "status"],
  Summary: ["Метрика", "Значение"]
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

function ensureSheet(ss, name) {
  return getOrCreateSheet(ss, name, SHEET_HEADERS[name] || []);
}

function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet(ss, SHEETS.LIKES);
  ensureSheet(ss, SHEETS.EVENTS);
  ensureSheet(ss, SHEETS.SUBMISSIONS);
  ensureSheet(ss, SHEETS.BUGS);

  const summary = ensureSheet(ss, SHEETS.SUMMARY);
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
  const sheet = ensureSheet(ss, SHEETS.LIKES);
  const values = sheet.getDataRange().getValues();
  const likes = {};
  for (let i = 1; i < values.length; i++) {
    const key = String(values[i][0] || "").trim();
    if (key) likes[key] = Math.max(0, Number(values[i][1] || 0));
  }
  return likes;
}

function readSubmissionData(ss) {
  const sheet = ensureSheet(ss, SHEETS.SUBMISSIONS);
  const values = sheet.getDataRange().getValues();
  const approved = [];
  const statuses = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const id = String(row[0] || "").trim();
    const rawStatus = String(row[9] || "pending").trim().toLowerCase();
    let normalized = "pending";
    if (APPROVED_STATUSES.indexOf(rawStatus) !== -1) normalized = "approved";
    else if (rawStatus === "deleted" || rawStatus === "удалено" || rawStatus === "removed") normalized = "deleted";
    else if (rawStatus === "rejected" || rawStatus === "отклонено") normalized = "rejected";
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
  const sheet = ensureSheet(ss, SHEETS.BUGS);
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

function readPublicStats(ss, likesMap) {
  let totalLikes = 0;
  Object.keys(likesMap || {}).forEach(function(key) {
    totalLikes += Math.max(0, Number(likesMap[key] || 0));
  });

  let totalViews = 0;
  let totalDownloads = 0;
  const eventsSheet = ss.getSheetByName(SHEETS.EVENTS);
  if (eventsSheet && eventsSheet.getLastRow() > 1) {
    const evRows = eventsSheet.getDataRange().getValues();
    for (let i = 1; i < evRows.length; i++) {
      const ev = String(evRows[i][1] || "").trim();
      if (ev === "tab_view" || ev === "site_loaded") totalViews++;
      else if (ev === "template_download") totalDownloads++;
    }
  }

  let totalSubmissions = 0;
  const subSheet = ss.getSheetByName(SHEETS.SUBMISSIONS);
  if (subSheet && subSheet.getLastRow() > 1) {
    const subRows = subSheet.getDataRange().getValues();
    for (let i = 1; i < subRows.length; i++) {
      const id = String(subRows[i][0] || "").trim();
      const content = String(subRows[i][5] || "").trim();
      if (id || content) totalSubmissions++;
    }
  }

  return {
    totalLikes: totalLikes,
    totalViews: totalViews,
    totalDownloads: totalDownloads,
    totalSubmissions: totalSubmissions
  };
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
    const likesMap = readLikesMap(ss);
    const subData = readSubmissionData(ss);
    return jsonResponse({
      ok: true,
      likes: likesMap,
      stats: readPublicStats(ss, likesMap),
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

function getBotToken() {
  return String(TELEGRAM_BOT_TOKEN || "").trim();
}

function escapeTgHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function tgApi(method, payload) {
  const token = getBotToken();
  if (!token) return null;
  try {
    const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify(payload || {}),
      muteHttpExceptions: true
    });
    const parsed = JSON.parse(res.getContentText());
    if (!parsed.ok) {
      console.warn("Telegram API warning (" + method + "):", res.getContentText());
    }
    return parsed;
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
  const token = getBotToken();
  if (!token) {
    throw new Error("Сначала вставь токен от @BotFather в TELEGRAM_BOT_TOKEN!");
  }
  const webAppUrl = String(WEB_APP_URL || "").trim();
  if (!webAppUrl || webAppUrl.indexOf("https://script.google.com/macros/") !== 0) {
    throw new Error("Проверь WEB_APP_URL — должна быть ссылка https://script.google.com/macros/s/.../exec");
  }

  try {
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty("PROCESSED_TG_UPDATES");
    props.deleteProperty("MAX_TG_UPDATE_ID");
  } catch (err) {}

  tgApi("deleteWebhook", { drop_pending_updates: true });

  const webhookRes = tgApi("setWebhook", {
    url: webAppUrl,
    drop_pending_updates: true,
    allowed_updates: ["message", "callback_query"]
  });
  Logger.log("setWebhook: " + JSON.stringify(webhookRes));
  if (!webhookRes || !webhookRes.ok) {
    throw new Error("Telegram не принял webhook: " + JSON.stringify(webhookRes));
  }

  const cmdRes = tgApi("setMyCommands", {
    commands: [
      { command: "start", description: "Главное меню бота" },
      { command: "lifehack", description: "Предложить лайфхак на сайт" },
      { command: "bug", description: "Сообщить о баге на сайте" }
    ]
  });
  Logger.log("setMyCommands: " + JSON.stringify(cmdRes));

  const meRes = tgApi("getMe", {});
  const infoRes = tgApi("getWebhookInfo", {});
  Logger.log("getMe: " + JSON.stringify(meRes));
  Logger.log("getWebhookInfo: " + JSON.stringify(infoRes));
  Logger.log("Зарегистрированные админ-чаты: " + JSON.stringify(getAdminChatIds()));
}

function checkTelegramWebhook() {
  if (!getBotToken()) throw new Error("Заполни TELEGRAM_BOT_TOKEN!");
  Logger.log("getMe: " + JSON.stringify(tgApi("getMe", {})));
  Logger.log("getWebhookInfo: " + JSON.stringify(tgApi("getWebhookInfo", {})));
  Logger.log("Админ-чаты: " + JSON.stringify(getAdminChatIds()));
}

function normalizeUsername(username) {
  return String(username || "").trim().replace(/^@+/, "").toLowerCase();
}

function isAdminUser(from) {
  const uname = normalizeUsername(from && from.username);
  if (!uname) return false;
  return ADMIN_USERNAMES.some(function(u) { return normalizeUsername(u) === uname; });
}

function registerAdminIfMatched(chat, from) {
  if (!isAdminUser(from) || !chat || !chat.id) return;
  if (chat.type && chat.type !== "private") return;
  const uname = normalizeUsername(from.username);
  try {
    PropertiesService.getScriptProperties().setProperty("ADMIN_CHAT_" + uname, String(chat.id));
  } catch (err) {}
}

function getAdminChatIds() {
  const list = String(TELEGRAM_ADMIN_CHAT_ID || "")
    .split(/[,\s]+/)
    .map(function(s) { return s.trim(); })
    .filter(Boolean);
  try {
    const props = PropertiesService.getScriptProperties();
    ADMIN_USERNAMES.forEach(function(raw) {
      const uname = normalizeUsername(raw);
      if (!uname) return;
      const savedId = props.getProperty("ADMIN_CHAT_" + uname);
      if (savedId && list.indexOf(String(savedId).trim()) === -1) {
        list.push(String(savedId).trim());
      }
    });
  } catch (err) {}
  return list;
}

function isAllowedAdmin(chatId, from) {
  if (isAdminUser(from)) return true;
  const explicit = String(TELEGRAM_ADMIN_CHAT_ID || "")
    .split(/[,\s]+/)
    .map(function(s) { return s.trim(); })
    .filter(Boolean);
  return explicit.indexOf(String(chatId || "").trim()) !== -1;
}

/* ==================== УВЕДОМЛЕНИЯ АДМИНАМ ==================== */

function notifySubmission(data, targetChatOverride) {
  const targets = targetChatOverride ? [String(targetChatOverride)] : getAdminChatIds();
  if (!getBotToken() || !targets.length) return;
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
  if (!getBotToken() || !targets.length) return;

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

function sendStartMenu(chatId, from) {
  const isAdmin = isAllowedAdmin(chatId, from);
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
    keyboard.push([
      { text: "🗑 Удалить опубликованное", callback_data: "cmd_published" }
    ]);
  }

  const roleLine = isAdmin
    ? "\n\n🛡 <b>Вы вошли как администратор</b> — новые заявки и баги автоматически приходят в этот чат."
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
    const props = PropertiesService.getScriptProperties();
    const key = "TG_STEP_" + String(chatId);
    if (step) {
      props.setProperty(key, JSON.stringify({ step: String(step), ts: Date.now() }));
    } else {
      props.deleteProperty(key);
    }
  } catch (err) {}
}

function getUserStep(chatId) {
  try {
    const props = PropertiesService.getScriptProperties();
    const key = "TG_STEP_" + String(chatId);
    const raw = props.getProperty(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.step || (Date.now() - Number(parsed.ts || 0) > 1800000)) {
      props.deleteProperty(key);
      return null;
    }
    return parsed.step;
  } catch (err) {
    return null;
  }
}

function saveSubmissionRecord(ss, payload) {
  const sheet = ensureSheet(ss, SHEETS.SUBMISSIONS);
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
  const sheet = ensureSheet(ss, SHEETS.BUGS);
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
  const likesMap = readLikesMap(ss);
  const pub = readPublicStats(ss, likesMap);

  const subRows = ensureSheet(ss, SHEETS.SUBMISSIONS).getDataRange().getValues();
  let subPending = 0, subApproved = 0;
  for (let i = 1; i < subRows.length; i++) {
    const st = String(subRows[i][9] || "").trim().toLowerCase();
    if (APPROVED_STATUSES.indexOf(st) !== -1) subApproved++;
    else if (st === "pending" || st === "") subPending++;
  }

  const bugRows = ensureSheet(ss, SHEETS.BUGS).getDataRange().getValues();
  let bugNew = 0, bugResolved = 0;
  for (let i = 1; i < bugRows.length; i++) {
    const st = String(bugRows[i][7] || "").trim().toLowerCase();
    if (st === "resolved" || st === "fixed" || st === "пофикшено") bugResolved++;
    else if (st !== "rejected") bugNew++;
  }

  return [
    "📊 <b>Статистика сайта ИПФ ПГНИУ</b>",
    "👀 Просмотров разделов: <b>" + pub.totalViews + "</b>",
    "❤️ Всего лайков: <b>" + pub.totalLikes + "</b>",
    "📥 Скачиваний шаблонов: <b>" + pub.totalDownloads + "</b>",
    "💡 Материалы: <b>" + pub.totalSubmissions + "</b> всего (<b>" + subApproved + "</b> одобрено, <b>" + subPending + "</b> на проверке)",
    "🐞 Баги: <b>" + bugNew + "</b> в работе, <b>" + bugResolved + "</b> пофикшено"
  ].join("\n");
}

function sendPendingList(chatId, ss) {
  const rows = ensureSheet(ss, SHEETS.SUBMISSIONS).getDataRange().getValues();
  let sent = 0;
  for (let i = rows.length - 1; i >= 1 && sent < 8; i--) {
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

function sendPublishedList(chatId, ss) {
  const rows = ensureSheet(ss, SHEETS.SUBMISSIONS).getDataRange().getValues();
  let sent = 0;
  for (let i = rows.length - 1; i >= 1 && sent < 12; i--) {
    const r = rows[i];
    const id = String(r[0] || "").trim();
    const st = String(r[9] || "").trim().toLowerCase();
    if (!id || APPROVED_STATUSES.indexOf(st) === -1) continue;
    const typeLabel = TYPE_LABELS[String(r[1] || "lifehack")] || String(r[1] || "Материал");
    const title = String(r[2] || "Без названия");
    const content = String(r[5] || "").slice(0, 300);
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "📌 <b>Опубликовано на сайте</b>\n<b>Тип:</b> " + escapeTgHtml(typeLabel) +
        "\n<b>Заголовок:</b> " + escapeTgHtml(title) +
        (content ? "\n" + escapeTgHtml(content) : ""),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🗑 Удалить с сайта", callback_data: "delete_sub:" + id }]]
      }
    });
    sent++;
  }
  if (!sent) {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "📭 Сейчас на сайте нет опубликованных через бота материалов (базовые карточки из data/lifehacks.json редактируются в репозитории)."
    });
  }
}

function handleFastTelegramAction(data) {
  if (data.callback_query) {
    const cb = data.callback_query;
    const chat = cb.message && cb.message.chat;
    const chatId = chat && chat.id;
    const rawData = String(cb.data || "");
    if (!chatId) return false;
    if (rawData === "user_lifehack" || rawData === "user_bug" || rawData === "user_cancel") {
      registerAdminIfMatched(chat, cb.from);
      if (rawData === "user_lifehack") {
        tgApi("answerCallbackQuery", { callback_query_id: cb.id });
        setUserStep(chatId, "lifehack");
        tgApi("sendMessage", {
          chat_id: chatId,
          text: "💡 Напиши свой лайфхак одним сообщением (можно с заголовком в первой строке) — я сразу передам его админам на проверку.",
          reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
        });
      } else if (rawData === "user_bug") {
        tgApi("answerCallbackQuery", { callback_query_id: cb.id });
        setUserStep(chatId, "bug");
        tgApi("sendMessage", {
          chat_id: chatId,
          text: "🐞 Опиши баг одним сообщением (что именно не работает и в каком разделе) — я сразу отправлю его разработчикам.",
          reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
        });
      } else {
        tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Отменено" });
        setUserStep(chatId, null);
        sendStartMenu(chatId, cb.from);
      }
      return true;
    }
    return false;
  }

  if (data.message && data.message.text) {
    const msg = data.message;
    const chatId = msg.chat && msg.chat.id;
    const text = String(msg.text || "").trim();
    const cmd = text.toLowerCase();
    if (!chatId || !text) return false;

    if (cmd.indexOf("/start") === 0 || cmd.indexOf("/menu") === 0) {
      registerAdminIfMatched(msg.chat, msg.from);
      setUserStep(chatId, null);
      sendStartMenu(chatId, msg.from);
      return true;
    }
    if (cmd.indexOf("/lifehack") === 0 && !text.replace(/^\/lifehack(?:@\S+)?\s*/i, "").trim()) {
      registerAdminIfMatched(msg.chat, msg.from);
      setUserStep(chatId, "lifehack");
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "💡 Напиши свой лайфхак следующим сообщением:",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
      });
      return true;
    }
    if (cmd.indexOf("/bug") === 0 && !text.replace(/^\/bug(?:@\S+)?\s*/i, "").trim()) {
      registerAdminIfMatched(msg.chat, msg.from);
      setUserStep(chatId, "bug");
      tgApi("sendMessage", {
        chat_id: chatId,
        text: "🐞 Опиши баг следующим сообщением:",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
      });
      return true;
    }
  }
  return false;
}

function withSheetLock(fn) {
  const lock = LockService.getScriptLock();
  let hasLock = false;
  try {
    hasLock = lock.tryLock(8000);
    return fn();
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (err) {}
    }
  }
}

function handleTelegramCallback(cb, ss) {
  const chat = cb && cb.message && cb.message.chat;
  const chatId = chat && chat.id;
  if (!chatId) return;
  registerAdminIfMatched(chat, cb.from);

  const rawData = String(cb.data || "");

  if (rawData === "user_lifehack") {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    setUserStep(chatId, "lifehack");
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "💡 Напиши свой лайфхак одним сообщением (можно с заголовком в первой строке) — я сразу передам его админам на проверку.",
      reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
    });
    return;
  }

  if (rawData === "user_bug") {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id });
    setUserStep(chatId, "bug");
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "🐞 Опиши баг одним сообщением (что именно не работает и в каком разделе) — я сразу отправлю его разработчикам.",
      reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "user_cancel" }]] }
    });
    return;
  }

  if (rawData === "user_cancel") {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Отменено" });
    setUserStep(chatId, null);
    sendStartMenu(chatId, cb.from);
    return;
  }

  if (!isAllowedAdmin(chatId, cb.from)) {
    tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: "Эта кнопка доступна только администратору.", show_alert: true });
    return;
  }

  // Гасим крутилку на кнопке СРАЗУ до любых операций с таблицей
  const quickToast = rawData.indexOf("delete_sub:") === 0 ? "Удаляю с сайта..." :
    rawData.indexOf("approve:") === 0 ? "Публикую..." :
    rawData.indexOf("reject:") === 0 ? "Отклоняю..." :
    rawData.indexOf("bug_done:") === 0 ? "Отмечаю..." :
    rawData.indexOf("bug_reject:") === 0 ? "Отклоняю..." : "";
  tgApi("answerCallbackQuery", { callback_query_id: cb.id, text: quickToast });

  const sheetDoc = ss || SpreadsheetApp.getActiveSpreadsheet();

  if (rawData === "cmd_stats") {
    tgApi("sendMessage", { chat_id: chatId, text: buildTelegramStats(sheetDoc), parse_mode: "HTML" });
    return;
  }

  if (rawData === "cmd_pending") {
    sendPendingList(chatId, sheetDoc);
    return;
  }

  if (rawData === "cmd_published") {
    sendPublishedList(chatId, sheetDoc);
    return;
  }

  const sep = rawData.indexOf(":");
  if (sep === -1) return;
  const action = rawData.slice(0, sep);
  const targetId = rawData.slice(sep + 1);
  const adminName = (cb.from && cb.from.username) ? ("@" + cb.from.username) : ((cb.from && cb.from.first_name) || "админ");

  let statusTag = "";
  let nextMarkup = { inline_keyboard: [] };

  withSheetLock(function() {
    if (action === "approve") {
      const ok = updateRowStatusById(sheetDoc, SHEETS.SUBMISSIONS, 0, 9, targetId, "approved");
      statusTag = ok ? "✅ <b>ОДОБРЕНО И ОПУБЛИКОВАНО</b>" : "⚠️ Запись не найдена";
      if (ok) {
        nextMarkup = { inline_keyboard: [[{ text: "🗑 Удалить с сайта", callback_data: "delete_sub:" + targetId }]] };
      }
    } else if (action === "reject") {
      const ok = updateRowStatusById(sheetDoc, SHEETS.SUBMISSIONS, 0, 9, targetId, "rejected");
      statusTag = ok ? "❌ <b>ОТКЛОНЕНО</b>" : "⚠️ Запись не найдена";
    } else if (action === "delete_sub") {
      const ok = updateRowStatusById(sheetDoc, SHEETS.SUBMISSIONS, 0, 9, targetId, "deleted");
      statusTag = ok ? "🗑 <b>УДАЛЕНО С САЙТА</b>" : "⚠️ Запись не найдена";
    } else if (action === "bug_done") {
      const ok = updateRowStatusById(sheetDoc, SHEETS.BUGS, 0, 7, targetId, "resolved");
      statusTag = ok ? "✅ <b>ПОФИКШЕНО</b>" : "⚠️ Баг не найден";
    } else if (action === "bug_reject") {
      const ok = updateRowStatusById(sheetDoc, SHEETS.BUGS, 0, 7, targetId, "rejected");
      statusTag = ok ? "❌ <b>ОТКЛОНЕНО</b>" : "⚠️ Баг не найден";
    }
  });

  if (cb.message && statusTag) {
    const originalText = escapeTgHtml(cb.message.text || "");
    tgApi("editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text: originalText + "\n\n" + statusTag + " (" + escapeTgHtml(adminName) + ")",
      parse_mode: "HTML",
      reply_markup: nextMarkup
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
    withSheetLock(function() {
      saveSubmissionRecord(ss || SpreadsheetApp.getActiveSpreadsheet(), payload);
    });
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
    withSheetLock(function() {
      saveBugRecord(ss || SpreadsheetApp.getActiveSpreadsheet(), payload);
    });
    notifyBug(payload);
    tgApi("sendMessage", { chat_id: chatId, text: "✅ Баг-репорт передан разработчикам! Спасибо за помощь 🐞" });
  }
}

function handleTelegramMessage(msg, ss) {
  const chatId = msg && msg.chat && msg.chat.id;
  const text = String((msg && msg.text) || "").trim();
  const cmd = text.toLowerCase();
  if (!chatId || !text) return;

  registerAdminIfMatched(msg.chat, msg.from);

  if (cmd.indexOf("/start") === 0 || cmd.indexOf("/menu") === 0) {
    setUserStep(chatId, null);
    sendStartMenu(chatId, msg.from);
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

  // Админ-команды (доступны для @gbelg автоматически)
  if (cmd.indexOf("/stats") === 0) {
    if (!isAllowedAdmin(chatId, msg.from)) {
      tgApi("sendMessage", { chat_id: chatId, text: "⛔ Эта команда доступна только администратору." });
      return;
    }
    tgApi("sendMessage", { chat_id: chatId, text: buildTelegramStats(ss || SpreadsheetApp.getActiveSpreadsheet()), parse_mode: "HTML" });
    return;
  }

  if (cmd.indexOf("/pending") === 0) {
    if (!isAllowedAdmin(chatId, msg.from)) {
      tgApi("sendMessage", { chat_id: chatId, text: "⛔ Эта команда доступна только администратору." });
      return;
    }
    sendPendingList(chatId, ss || SpreadsheetApp.getActiveSpreadsheet());
    return;
  }

  if (cmd.indexOf("/published") === 0 || cmd.indexOf("/delete") === 0) {
    if (!isAllowedAdmin(chatId, msg.from)) {
      tgApi("sendMessage", { chat_id: chatId, text: "⛔ Эта команда доступна только администратору." });
      return;
    }
    sendPublishedList(chatId, ss || SpreadsheetApp.getActiveSpreadsheet());
    return;
  }

  // Если пользователь нажал кнопку и прислал текст следом
  const step = getUserStep(chatId);
  if (step === "lifehack" || step === "bug") {
    setUserStep(chatId, null);
    submitFromTelegram(ss || SpreadsheetApp.getActiveSpreadsheet(), msg, step, text);
    return;
  }

  // Обычное сообщение в личке без выбранного шага -> короткая подсказка (не спамим полным меню)
  if (msg.chat.type === "private") {
    tgApi("sendMessage", {
      chat_id: chatId,
      text: "Чтобы предложить лайфхак — нажми /lifehack, сообщить о баге — /bug, открыть меню — /start."
    });
  }
}

/* ==================== ТОЧКА ВХОДА POST (САЙТ + TELEGRAM) ==================== */

function isDuplicateTgUpdate(updateId) {
  if (updateId === undefined || updateId === null) return false;
  const numId = Number(updateId);
  try {
    const props = PropertiesService.getScriptProperties();
    const maxId = Number(props.getProperty("MAX_TG_UPDATE_ID") || 0);
    if (maxId > 0 && numId < maxId - 500) return true;

    let recent = [];
    try { recent = JSON.parse(props.getProperty("PROCESSED_TG_UPDATES") || "[]"); } catch (err) { recent = []; }
    if (recent.indexOf(numId) !== -1) return true;

    recent.push(numId);
    if (recent.length > 120) recent = recent.slice(recent.length - 120);
    props.setProperty("PROCESSED_TG_UPDATES", JSON.stringify(recent));
    if (numId > maxId) props.setProperty("MAX_TG_UPDATE_ID", String(numId));
  } catch (err) {
    return isDuplicateCacheKey("tg_upd_" + numId, 21600);
  }
  return false;
}

function isStaleTgMessage(data) {
  const msgDate = data && data.message && Number(data.message.date || 0);
  if (!msgDate) return false;
  const ageSec = Math.floor(Date.now() / 1000) - msgDate;
  return ageSec > 120;
}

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
  try {
    let data = {};
    try {
      const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
      data = JSON.parse(raw);
    } catch (parseErr) {
      return jsonResponse({ ok: false, error: "Invalid JSON" });
    }

    // 1. Все входящие события Telegram обрабатываются БЕЗ общего лока (чтобы кнопки и команды никогда не зависали)
    if (data.update_id !== undefined) {
      if (isDuplicateTgUpdate(data.update_id) || isStaleTgMessage(data)) {
        return jsonResponse({ ok: true, duplicate: true });
      }
      if (handleFastTelegramAction(data)) {
        return jsonResponse({ ok: true });
      }
      if (data.callback_query) {
        handleTelegramCallback(data.callback_query, null);
        return jsonResponse({ ok: true });
      }
      if (data.message) {
        handleTelegramMessage(data.message, null);
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    }

    // Дедупликация заявок и баг-репортов с сайта по id
    if (data.id && ((data.type && data.content) || (data.kind && data.description) || (data.title && data.description))) {
      if (isDuplicateCacheKey("web_id_" + data.id, 3600)) {
        return jsonResponse({ ok: true, duplicate: true });
      }
    }

    // 2. События и отправки с сайта — под коротким локом записи в таблицу
    return withSheetLock(function() {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const now = new Date().toISOString();

      // Лайки с сайта
      if (data.action === "like" && data.key) {
        const sheet = ensureSheet(ss, SHEETS.LIKES);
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

      // События аналитики
      if (data.action === "event" || data.event) {
        const sheet = ensureSheet(ss, SHEETS.EVENTS);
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

      // Предложенные материалы с сайта
      if (data.type && data.content) {
        saveSubmissionRecord(ss, data);
        notifySubmission(data);
        return jsonResponse({ ok: true });
      }

      // Баг-репорты с сайта
      if ((data.title || data.kind) && data.description) {
        saveBugRecord(ss, data);
        notifyBug(data);
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ ok: false, error: "Unknown payload" });
    });
  } catch (err) {
    console.error("doPost error:", err);
    return jsonResponse({ ok: false, error: String(err) });
  }
}
