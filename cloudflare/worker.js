/**
 * Cloudflare Worker для Telegram-бота @ipf_psu_mod_bot и быстрого прокси сайта «ИПФ — навигатор первокурсника».
 *
 * Переменные окружения (Cloudflare Dashboard -> Worker -> Settings -> Variables and Secrets):
 *   - TELEGRAM_BOT_TOKEN (Secret) : токен бота от @BotFather
 *   - GAS_URL            (Text)   : URL веб-приложения Google Apps Script (.../exec)
 *   - ADMIN_USERNAMES    (Text)   : необязательно, по умолчанию "gbelg"
 *   - SITE_URL           (Text)   : необязательно, по умолчанию "https://valnya9621.github.io/IPF_PSU/"
 *   - TELEGRAM_ADMIN_CHAT_ID (Text): необязательно, ID админ-группы
 *
 * KV Namespace binding (Settings -> Bindings -> KV Namespace):
 *   - BOT_KV                      : для хранения admin chat_id, шагов диалога, дедупликации и кэша
 */

const DEFAULT_SITE_URL = "https://valnya9621.github.io/IPF_PSU/";
const MEM_STORE = new Map();

const TYPE_LABELS = {
  lifehack: "Лайфхак",
  teacherTip: "Совет по преподавателю",
  spot: "Совет по столовой / месту",
  glossary: "Термин в словарик",
  template: "Пожелание по шаблону",
  quote: "Цитата"
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

/* ==================== KV + IN-MEMORY FALLBACK ==================== */

async function kvGet(env, key) {
  if (env.BOT_KV) {
    try {
      return await env.BOT_KV.get(key);
    } catch {}
  }
  const hit = MEM_STORE.get(key);
  if (!hit) return null;
  if (hit.exp && Date.now() > hit.exp) {
    MEM_STORE.delete(key);
    return null;
  }
  return hit.val;
}

async function kvPut(env, key, value, ttlSeconds = 3600) {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  // KV требует минимум 60 секунд expirationTtl
  const safeTtl = Math.max(60, Number(ttlSeconds || 3600));
  if (env.BOT_KV) {
    try {
      await env.BOT_KV.put(key, str, { expirationTtl: safeTtl });
      return;
    } catch {}
  }
  MEM_STORE.set(key, { val: str, exp: Date.now() + safeTtl * 1000 });
}

async function kvDelete(env, key) {
  if (env.BOT_KV) {
    try {
      await env.BOT_KV.delete(key);
    } catch {}
  }
  MEM_STORE.delete(key);
}

/* ==================== НАСТРОЙКИ И АДМИНЫ ==================== */

function getSiteUrl(env) {
  return String(env.SITE_URL || DEFAULT_SITE_URL).trim();
}

function getAdminUsernames(env) {
  return String(env.ADMIN_USERNAMES || "gbelg")
    .split(/[,\s]+/)
    .map((u) => u.trim().replace(/^@+/, "").toLowerCase())
    .filter(Boolean);
}

function isAdminUser(env, from) {
  const uname = String((from && from.username) || "").trim().replace(/^@+/, "").toLowerCase();
  if (!uname) return false;
  return getAdminUsernames(env).includes(uname);
}

async function registerAdminIfMatched(env, chat, from) {
  if (!isAdminUser(env, from) || !chat || !chat.id) return;
  if (chat.type && chat.type !== "private") return;
  const uname = String(from.username || "").trim().replace(/^@+/, "").toLowerCase();
  // Сохраняем на год (макс. TTL KV без продления — 30 дней, обновляется при каждом взаимодействии)
  await kvPut(env, `admin_chat:${uname}`, String(chat.id), 2592000);
}

async function getAdminChatIds(env) {
  const list = String(env.TELEGRAM_ADMIN_CHAT_ID || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const uname of getAdminUsernames(env)) {
    const id = await kvGet(env, `admin_chat:${uname}`);
    if (id && !list.includes(String(id).trim())) {
      list.push(String(id).trim());
    }
  }
  return list;
}

function isAllowedAdmin(env, chatId, from) {
  if (isAdminUser(env, from)) return true;
  const explicit = String(env.TELEGRAM_ADMIN_CHAT_ID || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return explicit.includes(String(chatId || "").trim());
}

/* ==================== TELEGRAM API ==================== */

function escapeTgHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function tgApi(env, method, payload = {}) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch (err) {
    console.error(`Telegram API error (${method}):`, err);
    return null;
  }
}

/* ==================== КЭШ И СВЯЗЬ С GOOGLE APPS SCRIPT ==================== */

async function bustPublicCache(env) {
  await kvDelete(env, "public_cache_v1");
}

async function callGasGet(env, query) {
  const gasUrl = String(env.GAS_URL || "").trim();
  if (!gasUrl) return null;
  const sep = gasUrl.includes("?") ? "&" : "?";
  const res = await fetch(`${gasUrl}${sep}${query}&_t=${Date.now()}`, {
    method: "GET",
    redirect: "follow"
  });
  if (!res.ok) throw new Error(`GAS GET HTTP ${res.status}`);
  return await res.json();
}

async function callGasPost(env, payload) {
  const gasUrl = String(env.GAS_URL || "").trim();
  if (!gasUrl) return { ok: false, error: "GAS_URL not set" };
  try {
    const res = await fetch(gasUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return { ok: false, error: `GAS POST HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    console.error("GAS POST error:", err);
    return { ok: false, error: String(err) };
  }
}

/* ==================== УВЕДОМЛЕНИЯ В TELEGRAM ==================== */

async function notifySubmission(env, data, targetChatOverride = null) {
  const targets = targetChatOverride ? [String(targetChatOverride)] : await getAdminChatIds(env);
  if (!env.TELEGRAM_BOT_TOKEN || !targets.length) return;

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

  await Promise.all(
    targets.map((chatId) =>
      tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: lines.join("\n"),
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Одобрить", callback_data: `approve:${data.id}` },
            { text: "❌ Отклонить", callback_data: `reject:${data.id}` }
          ]]
        }
      })
    )
  );
}

async function notifyBug(env, data) {
  const targets = await getAdminChatIds(env);
  if (!env.TELEGRAM_BOT_TOKEN || !targets.length) return;

  const title = data.title || data.kind || "Без названия";
  const lines = [
    "🐞 <b>Новый баг-репорт</b>",
    "<b>Название:</b> " + escapeTgHtml(title),
    "<b>Описание:</b>\n" + escapeTgHtml(String(data.description || "").slice(0, 1800)),
    "<b>Контакт:</b> " + escapeTgHtml(data.contact || "не указан")
  ];

  await Promise.all(
    targets.map((chatId) =>
      tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: lines.join("\n"),
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ Пофикшено", callback_data: `bug_done:${data.id}` },
            { text: "❌ Отклонить", callback_data: `bug_reject:${data.id}` }
          ]]
        }
      })
    )
  );
}

/* ==================== УВЕДОМЛЕНИЯ АВТОРАМ О РЕШЕНИИ ==================== */

async function saveAuthorMeta(env, itemId, meta) {
  if (!itemId || !meta || !meta.chatId) return;
  await kvPut(
    env,
    `author:${itemId}`,
    {
      chatId: String(meta.chatId),
      kind: meta.kind || "lifehack",
      preview: String(meta.preview || "").slice(0, 180)
    },
    2592000
  );
}

async function notifyAuthorDecision(env, targetId, action) {
  if (!targetId) return false;
  const raw = await kvGet(env, `author:${targetId}`);
  if (!raw) return false;

  let meta = null;
  try {
    meta = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return false;
  }
  if (!meta || !meta.chatId) return false;

  const siteUrl = escapeTgHtml(getSiteUrl(env));
  const preview = meta.preview ? `\n\n«${escapeTgHtml(meta.preview)}»` : "";
  let text = "";

  if (action === "approve") {
    text = `✅ <b>Твой лайфхак одобрен и опубликован на сайте!</b>${preview}\n\nСпасибо за вклад в навигатор ИПФ! Посмотреть: <a href="${siteUrl}">сайт ИПФ ПГНИУ</a>`;
  } else if (action === "reject") {
    text = `❌ <b>Твой материал не прошёл модерацию</b>${preview}\n\nЕсли хочешь, можешь уточнить текст и отправить снова через «💡 Предложить лайфхак».`;
  } else if (action === "delete_sub") {
    text = `🗑 <b>Твой материал был снят с публикации на сайте</b>${preview}`;
  } else if (action === "bug_done") {
    text = `✅ <b>Баг, о котором ты сообщил, исправлен!</b>${preview}\n\nСпасибо за помощь — статус уже обновился на <a href="${siteUrl}">сайте</a>.`;
  } else if (action === "bug_reject") {
    text = `❌ <b>Твой баг-репорт отклонён</b>${preview}\n\nВозможно, проблема уже не воспроизводится или решена ранее.`;
  } else {
    return false;
  }

  const res = await tgApi(env, "sendMessage", {
    chat_id: meta.chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true
  });
  return Boolean(res && res.ok);
}

/* ==================== КОМАНДЫ, КЛАВИАТУРЫ И ШАГИ БОТА ==================== */

function buildMainReplyKeyboard(isAdmin) {
  const rows = [
    [{ text: "💡 Предложить лайфхак" }, { text: "🐞 Сообщить о баге" }]
  ];
  if (isAdmin) {
    rows.push([{ text: "📋 На проверке" }, { text: "📊 Статистика" }]);
    rows.push([{ text: "🗑 Удалить с сайта" }, { text: "🏠 Главное меню" }]);
  } else {
    rows.push([{ text: "🌐 Сайт ИПФ" }, { text: "🏠 Главное меню" }]);
  }
  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true
  };
}

function buildBackReplyKeyboard() {
  return {
    keyboard: [[{ text: "⬅️ Назад" }, { text: "🏠 Главное меню" }]],
    resize_keyboard: true,
    is_persistent: true
  };
}

async function sendStartMenu(env, chatId, from) {
  const isAdmin = isAllowedAdmin(env, chatId, from);
  const siteUrl = escapeTgHtml(getSiteUrl(env));
  const roleLine = isAdmin
    ? "\n\n🛡 <b>Вы вошли как администратор</b> — новые заявки и баги автоматически приходят в этот чат."
    : "";

  await tgApi(env, "sendMessage", {
    chat_id: chatId,
    text: `👋 <b>Привет! Это бот «Навигатора первокурсника ИПФ ПГНИУ».</b>\n\nВыбери действие в меню внизу экрана — можно предложить лайфхак, сообщить о баге или открыть <a href="${siteUrl}">сайт ИПФ ПГНИУ</a>.${roleLine}`,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: buildMainReplyKeyboard(isAdmin)
  });
}

async function setUserStep(env, chatId, step) {
  const key = `tg_step:${chatId}`;
  if (step) await kvPut(env, key, String(step), 1800);
  else await kvDelete(env, key);
}

async function getUserStep(env, chatId) {
  return await kvGet(env, `tg_step:${chatId}`);
}

async function sendAdminStats(env, chatId) {
  const backMarkup = buildBackReplyKeyboard();
  try {
    const res = await callGasGet(env, "action=admin_lists");
    if (!res || !res.ok) throw new Error("bad admin_lists");
    const st = res.stats || {};
    const bs = res.bugSummary || {};
    const lines = [
      "📊 <b>Статистика сайта ИПФ ПГНИУ</b>",
      `👀 Просмотров разделов: <b>${Number(st.totalViews || 0)}</b>`,
      `❤️ Всего лайков: <b>${Number(st.totalLikes || 0)}</b>`,
      `📥 Скачиваний шаблонов: <b>${Number(st.totalDownloads || 0)}</b>`,
      `💡 Материалы: <b>${Number(st.totalSubmissions || 0)}</b> всего (<b>${(res.approved || []).length}</b> одобрено, <b>${(res.pending || []).length}</b> на проверке)`,
      `🐞 Баги: <b>${Number(bs.inWork || 0)}</b> в работе, <b>${Number(bs.resolved || 0)}</b> пофикшено`
    ];
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      reply_markup: backMarkup
    });
  } catch (err) {
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "⚠️ Не удалось получить статистику из Google Таблицы. Попробуй через пару секунд.",
      reply_markup: backMarkup
    });
  }
}

async function sendPendingList(env, chatId) {
  const backMarkup = buildBackReplyKeyboard();
  try {
    const res = await callGasGet(env, "action=admin_lists");
    const list = (res && res.pending) || [];
    if (!list.length) {
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "✅ Новых материалов на проверке нет.",
        reply_markup: backMarkup
      });
      return;
    }
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: `📋 <b>Материалы на проверке (${list.length}):</b>`,
      parse_mode: "HTML",
      reply_markup: backMarkup
    });
    for (const item of list.slice(0, 8)) {
      await notifySubmission(env, item, chatId);
    }
  } catch (err) {
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "⚠️ Не удалось загрузить список заявок.",
      reply_markup: backMarkup
    });
  }
}

async function sendPublishedList(env, chatId) {
  const backMarkup = buildBackReplyKeyboard();
  try {
    const res = await callGasGet(env, "action=admin_lists");
    const list = (res && res.approved) || [];
    if (!list.length) {
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "📭 Сейчас на сайте нет опубликованных через бота материалов (базовые карточки из data/lifehacks.json редактируются в репозитории).",
        reply_markup: backMarkup
      });
      return;
    }
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: `🗑 <b>Опубликовано через бота (${list.length}):</b>`,
      parse_mode: "HTML",
      reply_markup: backMarkup
    });
    for (const item of list.slice(0, 12)) {
      const typeLabel = TYPE_LABELS[item.type] || item.type || "Материал";
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "📌 <b>Опубликовано на сайте</b>\n<b>Тип:</b> " + escapeTgHtml(typeLabel) +
          "\n<b>Заголовок:</b> " + escapeTgHtml(item.title || "Без названия") +
          (item.content ? "\n" + escapeTgHtml(String(item.content).slice(0, 300)) : ""),
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "🗑 Удалить с сайта", callback_data: `delete_sub:${item.id}` }]]
        }
      });
    }
  } catch (err) {
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "⚠️ Не удалось загрузить опубликованные материалы.",
      reply_markup: backMarkup
    });
  }
}

function submitFromTelegram(env, ctx, msg, kind, rawContent) {
  const content = String(rawContent || "").trim();
  const chatId = msg.chat.id;
  const sender = (msg.from && msg.from.username) ? `@${msg.from.username}` : ((msg.from && msg.from.first_name) || "Telegram");
  const now = new Date().toISOString();
  const lines = content.split(/\r?\n/);
  const shortTitle = lines[0].slice(0, 80);
  const mainMarkup = buildMainReplyKeyboard(isAllowedAdmin(env, chatId, msg.from));

  if (kind === "lifehack") {
    const payload = {
      id: `tg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: "lifehack",
      title: lines.length > 1 ? shortTitle : `Совет от студента (${sender})`,
      category: "От студентов",
      related: "",
      content: lines.length > 1 ? lines.slice(1).join("\n").trim() : content,
      contact: sender,
      createdAt: now,
      status: "pending",
      fromWorker: true
    };
    ctx.waitUntil(
      Promise.all([
        saveAuthorMeta(env, payload.id, { chatId, kind: "lifehack", preview: content }),
        callGasPost(env, payload),
        notifySubmission(env, payload),
        tgApi(env, "sendMessage", {
          chat_id: chatId,
          text: "✅ Лайфхак отправлен админам на проверку! Как только его рассмотрят, я напишу тебе сюда 🙌",
          reply_markup: mainMarkup
        })
      ])
    );
  } else if (kind === "bug") {
    const payload = {
      id: `tgbug-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: shortTitle,
      section: "Telegram-бот",
      description: content,
      contact: sender,
      createdAt: now,
      status: "new",
      fromWorker: true
    };
    ctx.waitUntil(
      Promise.all([
        saveAuthorMeta(env, payload.id, { chatId, kind: "bug", preview: content }),
        callGasPost(env, payload),
        notifyBug(env, payload),
        tgApi(env, "sendMessage", {
          chat_id: chatId,
          text: "✅ Баг-репорт передан разработчикам! Когда баг проверят или исправят, я пришлю уведомление 🐞",
          reply_markup: mainMarkup
        })
      ])
    );
  }
}

async function handleCallbackQuery(env, ctx, cb) {
  const chat = cb && cb.message && cb.message.chat;
  const chatId = chat && chat.id;
  if (!chatId) return;

  await registerAdminIfMatched(env, chat, cb.from);
  const rawData = String(cb.data || "");

  if (rawData === "user_lifehack") {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id });
    await setUserStep(env, chatId, "lifehack");
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "💡 Напиши свой лайфхак одним сообщением (можно с заголовком в первой строке) — я сразу передам его админам на проверку.",
      reply_markup: buildBackReplyKeyboard()
    });
    return;
  }

  if (rawData === "user_bug") {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id });
    await setUserStep(env, chatId, "bug");
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "🐞 Опиши баг одним сообщением (что именно не работает и в каком разделе) — я сразу отправлю его разработчикам.",
      reply_markup: buildBackReplyKeyboard()
    });
    return;
  }

  if (rawData === "user_cancel") {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Отменено" });
    await setUserStep(env, chatId, null);
    await sendStartMenu(env, chatId, cb.from);
    return;
  }

  if (!isAllowedAdmin(env, chatId, cb.from)) {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Эта кнопка доступна только администратору.", show_alert: true });
    return;
  }

  const quickToast = rawData.startsWith("delete_sub:") ? "Удалено с сайта!"
    : rawData.startsWith("approve:") ? "Одобрено!"
    : rawData.startsWith("reject:") ? "Отклонено"
    : rawData.startsWith("bug_done:") ? "Отмечено как пофикшено!"
    : rawData.startsWith("bug_reject:") ? "Баг отклонён"
    : "";
  await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id, text: quickToast });

  if (rawData === "cmd_stats") {
    await sendAdminStats(env, chatId);
    return;
  }
  if (rawData === "cmd_pending") {
    await sendPendingList(env, chatId);
    return;
  }
  if (rawData === "cmd_published") {
    await sendPublishedList(env, chatId);
    return;
  }

  const sep = rawData.indexOf(":");
  if (sep === -1) return;
  const action = rawData.slice(0, sep);
  const targetId = rawData.slice(sep + 1);
  const adminName = (cb.from && cb.from.username) ? `@${cb.from.username}` : ((cb.from && cb.from.first_name) || "админ");

  let sheetName = "Submissions";
  let nextStatus = "";
  let statusTag = "";
  let nextMarkup = { inline_keyboard: [] };

  if (action === "approve") {
    nextStatus = "approved";
    statusTag = "✅ <b>ОДОБРЕНО И ОПУБЛИКОВАНО</b>";
    nextMarkup = { inline_keyboard: [[{ text: "🗑 Удалить с сайта", callback_data: `delete_sub:${targetId}` }]] };
  } else if (action === "reject") {
    nextStatus = "rejected";
    statusTag = "❌ <b>ОТКЛОНЕНО</b>";
  } else if (action === "delete_sub") {
    nextStatus = "deleted";
    statusTag = "🗑 <b>УДАЛЕНО С САЙТА</b>";
  } else if (action === "bug_done") {
    sheetName = "BugReports";
    nextStatus = "resolved";
    statusTag = "✅ <b>ПОФИКШЕНО</b>";
  } else if (action === "bug_reject") {
    sheetName = "BugReports";
    nextStatus = "rejected";
    statusTag = "❌ <b>ОТКЛОНЕНО</b>";
  } else {
    return;
  }

  ctx.waitUntil(
    Promise.all([
      bustPublicCache(env),
      callGasPost(env, { action: "update_status", sheet: sheetName, id: targetId, status: nextStatus })
    ])
  );

  const authorNotified = await notifyAuthorDecision(env, targetId, action);
  const notifiedBadge = authorNotified ? " · <i>автор уведомлён</i>" : "";

  if (cb.message && statusTag) {
    const originalText = escapeTgHtml(cb.message.text || "");
    await tgApi(env, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text: `${originalText}\n\n${statusTag} (${escapeTgHtml(adminName)})${notifiedBadge}`,
      parse_mode: "HTML",
      reply_markup: nextMarkup
    });
  }
}

async function handleTelegramMessage(env, ctx, msg) {
  const chatId = msg && msg.chat && msg.chat.id;
  const text = String((msg && msg.text) || "").trim();
  const cmd = text.toLowerCase();
  if (!chatId || !text) return;

  await registerAdminIfMatched(env, msg.chat, msg.from);
  const isAdmin = isAllowedAdmin(env, chatId, msg.from);

  if (
    cmd.startsWith("/start") ||
    cmd.startsWith("/menu") ||
    text === "🏠 Главное меню" ||
    text === "⬅️ Назад"
  ) {
    await setUserStep(env, chatId, null);
    await sendStartMenu(env, chatId, msg.from);
    return;
  }

  if (text === "🌐 Сайт ИПФ") {
    await setUserStep(env, chatId, null);
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "🌐 <b>Навигатор первокурсника ИПФ ПГНИУ</b>\n\nОткрой сайт по кнопке ниже:",
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🌐 Открыть сайт ИПФ ПГНИУ", url: getSiteUrl(env) }]]
      }
    });
    return;
  }

  if (text === "💡 Предложить лайфхак") {
    await setUserStep(env, chatId, "lifehack");
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "💡 Напиши свой лайфхак одним сообщением (можно с заголовком в первой строке) — я сразу передам его админам на проверку.",
      reply_markup: buildBackReplyKeyboard()
    });
    return;
  }

  if (text === "🐞 Сообщить о баге") {
    await setUserStep(env, chatId, "bug");
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "🐞 Опиши баг одним сообщением (что именно не работает и в каком разделе) — я сразу отправлю его разработчикам.",
      reply_markup: buildBackReplyKeyboard()
    });
    return;
  }

  if (cmd.startsWith("/lifehack")) {
    const rest = text.replace(/^\/lifehack(?:@\S+)?\s*/i, "").trim();
    if (rest) {
      await setUserStep(env, chatId, null);
      submitFromTelegram(env, ctx, msg, "lifehack", rest);
    } else {
      await setUserStep(env, chatId, "lifehack");
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "💡 Напиши свой лайфхак следующим сообщением:",
        reply_markup: buildBackReplyKeyboard()
      });
    }
    return;
  }

  if (cmd.startsWith("/bug")) {
    const rest = text.replace(/^\/bug(?:@\S+)?\s*/i, "").trim();
    if (rest) {
      await setUserStep(env, chatId, null);
      submitFromTelegram(env, ctx, msg, "bug", rest);
    } else {
      await setUserStep(env, chatId, "bug");
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "🐞 Опиши баг следующим сообщением:",
        reply_markup: buildBackReplyKeyboard()
      });
    }
    return;
  }

  if (cmd.startsWith("/stats") || text === "📊 Статистика") {
    await setUserStep(env, chatId, null);
    if (!isAdmin) {
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "⛔ Эта команда доступна только администратору.",
        reply_markup: buildMainReplyKeyboard(false)
      });
      return;
    }
    await sendAdminStats(env, chatId);
    return;
  }

  if (cmd.startsWith("/pending") || text === "📋 На проверке") {
    await setUserStep(env, chatId, null);
    if (!isAdmin) {
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "⛔ Эта команда доступна только администратору.",
        reply_markup: buildMainReplyKeyboard(false)
      });
      return;
    }
    await sendPendingList(env, chatId);
    return;
  }

  if (cmd.startsWith("/published") || cmd.startsWith("/delete") || text === "🗑 Удалить с сайта") {
    await setUserStep(env, chatId, null);
    if (!isAdmin) {
      await tgApi(env, "sendMessage", {
        chat_id: chatId,
        text: "⛔ Эта команда доступна только администратору.",
        reply_markup: buildMainReplyKeyboard(false)
      });
      return;
    }
    await sendPublishedList(env, chatId);
    return;
  }

  const step = await getUserStep(env, chatId);
  if (step === "lifehack" || step === "bug") {
    await setUserStep(env, chatId, null);
    submitFromTelegram(env, ctx, msg, step, text);
    return;
  }

  if (msg.chat && msg.chat.type === "private") {
    await tgApi(env, "sendMessage", {
      chat_id: chatId,
      text: "Выбери действие на клавиатуре внизу экрана — или нажми /start.",
      reply_markup: buildMainReplyKeyboard(isAdmin)
    });
  }
}

/* ==================== ДЕДУПЛИКАЦИЯ ==================== */

async function isDuplicateTgUpdate(env, updateId) {
  if (updateId === undefined || updateId === null) return false;
  const key = `tg_upd:${updateId}`;
  if (await kvGet(env, key)) return true;
  await kvPut(env, key, "1", 86400);
  return false;
}

function isStaleTgMessage(data) {
  const msgDate = data && data.message && Number(data.message.date || 0);
  if (!msgDate) return false;
  return (Math.floor(Date.now() / 1000) - msgDate) > 120;
}

async function isDuplicateWebSubmission(env, data) {
  const id = String((data && data.id) || "").trim();
  if (id) {
    if (await kvGet(env, `web_id:${id}`)) return true;
    await kvPut(env, `web_id:${id}`, "1", 3600);
  }
  const bodyText = String((data && (data.content || data.description)) || "").trim().slice(0, 120);
  const titleText = String((data && (data.title || data.kind)) || "").trim().slice(0, 80);
  const fpSource = `${(data && data.type) || "bug"}|${titleText}|${bodyText}`;
  const bytes = new TextEncoder().encode(fpSource);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const fpHash = Array.from(new Uint8Array(digest)).slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (await kvGet(env, `web_fp:${fpHash}`)) return true;
  await kvPut(env, `web_fp:${fpHash}`, "1", 120);
  return false;
}

/* ==================== ОСНОВНОЙ ОБРАБОТЧИК HTTP ==================== */

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    // Проверка состояния Worker
    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        worker: "ipf-psu-bot",
        kvBound: Boolean(env.BOT_KV),
        gasConfigured: Boolean(env.GAS_URL),
        botConfigured: Boolean(env.TELEGRAM_BOT_TOKEN)
      });
    }

    // Одноразовая привязка Webhook в браузере: https://<worker>/setup-webhook?token=<BOT_TOKEN>
    if (request.method === "GET" && url.pathname === "/setup-webhook") {
      const provided = String(url.searchParams.get("token") || "").trim();
      const expected = String(env.TELEGRAM_BOT_TOKEN || "").trim();
      if (!expected) {
        return jsonResponse({ ok: false, error: "Сначала добавь TELEGRAM_BOT_TOKEN в Variables and Secrets!" }, 400);
      }
      if (!provided || provided !== expected) {
        return jsonResponse({ ok: false, error: "Передай ?token=ТВОЙ_ТОКЕН_БОТА в адресе для подтверждения." }, 403);
      }
      const webhookUrl = `${url.origin}/telegram`;
      await tgApi(env, "deleteWebhook", { drop_pending_updates: true });
      const setRes = await tgApi(env, "setWebhook", {
        url: webhookUrl,
        drop_pending_updates: true,
        allowed_updates: ["message", "callback_query"]
      });
      const cmdRes = await tgApi(env, "setMyCommands", {
        commands: [
          { command: "start", description: "Главное меню бота" },
          { command: "lifehack", description: "Предложить лайфхак на сайт" },
          { command: "bug", description: "Сообщить о баге на сайте" }
        ]
      });
      const infoRes = await tgApi(env, "getWebhookInfo", {});
      return jsonResponse({
        ok: Boolean(setRes && setRes.ok),
        webhookUrl,
        setWebhook: setRes,
        setMyCommands: cmdRes,
        webhookInfo: infoRes
      });
    }

    // Публичные данные для сайта (с кэшем 20 сек на edge/KV для высокой нагрузки)
    if (request.method === "GET") {
      const action = url.searchParams.get("action") || "public";
      if (action === "public") {
        const cached = await kvGet(env, "public_cache_v1");
        if (cached) {
          return new Response(cached, {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8", "X-Cache": "HIT", ...CORS_HEADERS }
          });
        }
        try {
          const fresh = await callGasGet(env, "action=public");
          if (fresh && fresh.ok) {
            const serialized = JSON.stringify(fresh);
            ctx.waitUntil(kvPut(env, "public_cache_v1", serialized, 60));
            return jsonResponse(fresh, 200, { "X-Cache": "MISS" });
          }
          return jsonResponse(fresh || { ok: false, error: "Empty response from GAS" }, 502);
        } catch (err) {
          return jsonResponse({ ok: false, error: String(err) }, 502);
        }
      }

      if (action === "likes") {
        try {
          const fresh = await callGasGet(env, "action=likes");
          return jsonResponse(fresh || { ok: false });
        } catch (err) {
          return jsonResponse({ ok: false, error: String(err) }, 502);
        }
      }

      return jsonResponse({ ok: true, service: "IPF PSU Cloudflare Worker" });
    }

    // Входящий Webhook Telegram (быстрый edge-ответ <150 мс)
    if (request.method === "POST" && url.pathname === "/telegram") {
      try {
        const data = await request.json();
        if (data.update_id !== undefined) {
          if (await isDuplicateTgUpdate(env, data.update_id) || isStaleTgMessage(data)) {
            return jsonResponse({ ok: true, duplicate: true });
          }
          if (data.callback_query) {
            await handleCallbackQuery(env, ctx, data.callback_query);
          } else if (data.message) {
            await handleTelegramMessage(env, ctx, data.message);
          }
        }
        return jsonResponse({ ok: true });
      } catch (err) {
        console.error("Telegram webhook error:", err);
        return jsonResponse({ ok: true, warning: String(err) });
      }
    }

    // POST от сайта (лайки, события аналитики, материалы, баг-репорты)
    if (request.method === "POST") {
      try {
        const data = await request.json();

        // События аналитики: отвечаем сразу и пишем в таблицу в фоне
        if (data.action === "event" || data.event) {
          ctx.waitUntil(callGasPost(env, data));
          return jsonResponse({ ok: true });
        }

        // Лайки с сайта: проксируем в таблицу и сбрасываем кэш
        if (data.action === "like" && data.key) {
          const res = await callGasPost(env, data);
          ctx.waitUntil(bustPublicCache(env));
          return jsonResponse(res);
        }

        // Материалы с сайта: мгновенная дедупликация + 1 сообщение в Telegram + запись в таблицу в фоне
        if (data.type && data.content) {
          if (await isDuplicateWebSubmission(env, data)) {
            return jsonResponse({ ok: true, duplicate: true });
          }
          ctx.waitUntil(
            Promise.all([
              notifySubmission(env, data),
              callGasPost(env, { ...data, fromWorker: true }),
              bustPublicCache(env)
            ])
          );
          return jsonResponse({ ok: true });
        }

        // Баг-репорты с сайта
        if ((data.title || data.kind) && data.description) {
          if (await isDuplicateWebSubmission(env, data)) {
            return jsonResponse({ ok: true, duplicate: true });
          }
          ctx.waitUntil(
            Promise.all([
              notifyBug(env, data),
              callGasPost(env, { ...data, fromWorker: true }),
              bustPublicCache(env)
            ])
          );
          return jsonResponse({ ok: true });
        }

        return jsonResponse({ ok: false, error: "Unknown payload" }, 400);
      } catch (err) {
        return jsonResponse({ ok: false, error: String(err) }, 400);
      }
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }
};
