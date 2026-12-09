/*
 * ИПФ — навигатор первокурсника.
 * Настройки интеграций находятся в CONFIG. Все данные сайта загружаются из data/*.json.
 * Проект работает как статический сайт: для fetch JSON запускайте локальный HTTP-сервер,
 * например: python -m http.server 8000, а не открывайте index.html через file://.
 */
const CONFIG = {
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbx-H53xxJTApEt-T0R9IGIfBK4KSjfIcLFfUERvNDMBFAVCjkEjE7MadZ2s7gmQeByb/exec", // URL веб-приложения Google Apps Script (см. ANALYTICS_GUIDE.md) — собирает лайки, события, материалы и баг-репорты в Google Таблицу
  CONTENT_WEBHOOK_URL: "",       // Google Apps Script / Formspree / свой endpoint для предложенных материалов
  BUG_WEBHOOK_URL: "",           // отдельный endpoint для баг-репортов
  ANALYTICS_WEBHOOK_URL: "",     // необязательно: события аналитики в таблицу/endpoint
  YM_COUNTER_ID: null,             // ID счётчика Яндекс.Метрики; оставь null, если Метрика не включена
  SUPABASE_URL: "",                // URL проекта Supabase для общих лайков (например, "https://xxxxx.supabase.co")
  SUPABASE_ANON_KEY: "",           // Публичный ключ (anon public) из настроек Supabase
  ADMIN_TG_USERNAME: "gbelg", // Telegram username администратора без @
  SITE_TITLE: "Навигатор первокурсника ИПФ ПГНИУ",
  SHARE_TEXT: "Полезный навигатор для первокурсников ИПФ ПГНИУ: лайфхаки, шаблоны, словарик и полезные ссылки.",
  QR_SCRIPT_URL: "https://cdn.jsdelivr.net/npm/qrcode@1.5.4/build/qrcode.min.js"
};

const STORAGE = {
  theme: "ipf_theme_v1",
  likes: "ipf_likes_v1",
  milestones: "ipf_milestones_v1",
  submissions: "ipf_submissions_v1",
  bugReports: "ipf_bug_reports_v1",
  teacherTips: "ipf_teacher_tips_v1",
  analytics: "ipf_analytics_v1",
  remoteCache: "ipf_remote_cache_v1"
};

const DATA_FILES = {
  lifehacks: "data/lifehacks.json",
  templates: "data/templates.json",
  teachers: "data/teachers.json",
  spots: "data/spots.json",
  glossary: "data/glossary.json",
  milestones: "data/milestones.json"
};

const DATA = {};
const state = {
  activeTab: "home",
  lifehackCategory: "all",
  templateType: "all",
  lastContributionPayload: null,
  lastBugPayload: null,
  qrLoader: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (error) {
    console.warn(`Не удалось прочитать localStorage (${key})`, error);
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`Не удалось сохранить localStorage (${key})`, error);
    showToast("Браузер не разрешил сохранить данные на этом устройстве.");
    return false;
  }
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}

function safeURL(value) {
  if (!value) return "";
  try {
    const url = new URL(value, window.location.href);
    if (["http:", "https:", "file:"].includes(url.protocol)) return url.href;
    return "";
  } catch {
    return "";
  }
}

function showToast(message) {
  const toast = $("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(showToast.timeoutId);
  showToast.timeoutId = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
}

function setFormStatus(element, message, isError = false) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("is-error", isError);
}

async function loadJSON(name, path) {
  try {
    const response = await fetch(path, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (!Array.isArray(json)) throw new Error("Ожидался JSON-массив");
    DATA[name] = json;
  } catch (error) {
    console.error(`Не удалось загрузить ${path}:`, error);
    DATA[name] = [];
    showToast(`Не удалось загрузить ${path}. Проверьте JSON и запустите сайт через HTTP-сервер.`);
  }
}

async function loadAllData() {
  await Promise.all(Object.entries(DATA_FILES).map(([name, path]) => loadJSON(name, path)));
}

/* Аналитика: локальный учёт + Яндекс.Метрика + Google Apps Script / webhook. */
function recordLocalAnalytics(goal, params = {}) {
  const stats = readStorage(STORAGE.analytics, { tabViews: {}, downloads: {}, totalEvents: 0 });
  stats.totalEvents = Number(stats.totalEvents || 0) + 1;
  if (goal === "tab_view" && params.tab) {
    stats.tabViews[params.tab] = Number(stats.tabViews[params.tab] || 0) + 1;
  } else if (goal === "template_download" && params.id) {
    stats.downloads[params.id] = Number(stats.downloads[params.id] || 0) + 1;
  }
  stats.lastUpdated = new Date().toISOString();
  writeStorage(STORAGE.analytics, stats);
}

function trackEvent(goal, params = {}) {
  recordLocalAnalytics(goal, params);
  if (REMOTE_STATS) {
    if (goal === "tab_view" || goal === "site_loaded") REMOTE_STATS.totalViews = Number(REMOTE_STATS.totalViews || 0) + 1;
    else if (goal === "template_download") REMOTE_STATS.totalDownloads = Number(REMOTE_STATS.totalDownloads || 0) + 1;
  }
  const payload = {
    action: "event",
    event: goal,
    params,
    page: window.location.pathname,
    tab: state.activeTab,
    timestamp: new Date().toISOString(),
    viewport: `${window.innerWidth}x${window.innerHeight}`
  };
  const counterId = CONFIG.YM_COUNTER_ID || window.YM_COUNTER_ID;
  if (typeof window.ym === "function" && counterId) {
    try { window.ym(counterId, "reachGoal", goal, params); } catch (error) { console.debug("Метрика недоступна", error); }
  }
  const targetUrl = CONFIG.ANALYTICS_WEBHOOK_URL || CONFIG.APPS_SCRIPT_URL;
  if (targetUrl) {
    const isAppsScript = targetUrl.includes("script.google.com");
    fetch(targetUrl, {
      method: "POST",
      mode: "cors",
      headers: { "Content-Type": isAppsScript ? "text/plain;charset=utf-8" : "application/json" },
      body: JSON.stringify(payload),
      keepalive: true
    }).catch((error) => console.debug("Webhook аналитики не принял событие", error));
  }
}

async function postWebhook(url, payload) {
  if (!url) return { sent: false, reason: "not_configured" };
  try {
    const isAppsScript = url.includes("script.google.com");
    const response = await fetch(url, {
      method: "POST",
      mode: "cors",
      headers: { "Content-Type": isAppsScript ? "text/plain;charset=utf-8" : "application/json" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { sent: true };
  } catch (error) {
    console.warn("Не удалось отправить данные на webhook:", error);
    return { sent: false, reason: "network_error" };
  }
}

const REMOTE_APPROVED = [];
const REMOTE_SUBMISSION_STATUSES = {};
const REMOTE_BUG_STATUSES = {};
let REMOTE_STATS = null;
let lastRemoteSyncAt = 0;

function getApprovedItems(type) {
  return REMOTE_APPROVED.filter((item) => item.type === type);
}

function getPendingItems(type) {
  const approvedIds = new Set(REMOTE_APPROVED.map((item) => item.id).filter(Boolean));
  return readStorage(STORAGE.submissions, []).filter((item) => item.type === type && !approvedIds.has(item.id));
}

function getSubmissionStatusInfo(item) {
  const st = REMOTE_SUBMISSION_STATUSES[item.id] || item.status || "pending";
  if (st === "approved" || st === "published") return { cls: "status-ok", label: "✅ Одобрено" };
  if (st === "rejected") return { cls: "status-bad", label: "❌ Отклонено" };
  return { cls: "status-wait", label: "⏳ На проверке" };
}

function getBugStatusInfo(item) {
  const st = REMOTE_BUG_STATUSES[item.id] || item.status || "new";
  if (st === "resolved" || st === "fixed") return { cls: "status-ok", label: "✅ Пофикшено" };
  if (st === "rejected") return { cls: "status-bad", label: "❌ Отклонено" };
  return { cls: "status-wait", label: "⏳ В работе" };
}

function addPendingBadge(isPending, item = null) {
  if (!isPending) return "";
  if (item) {
    const info = getSubmissionStatusInfo(item);
    return `<span class="status-badge ${info.cls}">${info.label}</span>`;
  }
  return '<span class="moderation-label">На проверке</span>';
}

/* ------------------------------ Навигация ------------------------------ */
const TAB_LABELS = {
  home: "Главная", lifehacks: "Лайфхаки", templates: "Шаблоны", teachers: "Преподаватели",
  spots: "Где поесть", glossary: "Словарик", campus: "Кампус и FAQ",
  contribute: "Материалы студентов", support: "Поддержка"
};

const TAB_GROUPS = {
  home: "home",
  lifehacks: "study",
  templates: "study",
  glossary: "study",
  teachers: "people",
  campus: "campus",
  spots: "campus",
  contribute: "help",
  support: "help"
};

function openTab(tabName, options = {}) {
  const tab = TAB_LABELS[tabName] ? tabName : "home";
  const group = TAB_GROUPS[tab] || "home";
  state.activeTab = tab;
  $$("[data-panel]").forEach((panel) => panel.classList.toggle("is-active", panel.dataset.panel === tab));
  $$("[data-group]").forEach((button) => {
    const active = button.dataset.group === group;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  $$(".subtab-link[data-tab]").forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  });
  $("#mainNav")?.classList.remove("is-open");
  $("#menuToggle")?.setAttribute("aria-expanded", "false");
  if (!options.keepScroll) window.scrollTo({ top: 0, behavior: "smooth" });
  if (tab === "home") {
    renderHomeTopLifehacks();
    renderStatsSection();
  }
  if (tab === "contribute") updateContributionFormFields();
  trackEvent("tab_view", { tab, label: TAB_LABELS[tab] });
  if (["home", "lifehacks", "contribute", "support"].includes(tab)) {
    refreshRemoteDataIfStale();
  }
  if (options.updateHash !== false && history.replaceState) {
    history.replaceState(null, "", `#${tab}`);
  }
}

function bindNavigation() {
  document.addEventListener("click", (event) => {
    const mapButton = event.target.closest("[data-open-map]");
    if (mapButton) {
      openTab("campus", { keepScroll: true });
      requestAnimationFrame(() => $("#campusMapSection")?.scrollIntoView({ behavior: "smooth", block: "start" }));
      return;
    }
    const tabButton = event.target.closest("[data-tab]");
    if (tabButton) {
      openTab(tabButton.dataset.tab);
      return;
    }
    const homeLink = event.target.closest("[data-home-link]");
    if (homeLink) {
      event.preventDefault();
      openTab("home");
    }
  });
  $("#menuToggle")?.addEventListener("click", () => {
    const nav = $("#mainNav");
    const isOpen = nav.classList.toggle("is-open");
    $("#menuToggle").setAttribute("aria-expanded", String(isOpen));
  });
  const initialHash = window.location.hash.replace("#", "");
  if (TAB_LABELS[initialHash]) openTab(initialHash, { updateHash: false, keepScroll: true });
}

/* ------------------------------ Тема ------------------------------ */
function initTheme() {
  const savedTheme = readStorage(STORAGE.theme, "light");
  if (savedTheme === "dark") document.documentElement.dataset.theme = "dark";
  updateThemeButton();
  $("#themeToggle")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    if (next === "dark") document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    writeStorage(STORAGE.theme, next);
    updateThemeButton();
  });
}

function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  const button = $("#themeToggle");
  if (button) {
    button.textContent = dark ? "☀" : "☾";
    button.setAttribute("aria-label", dark ? "Включить светлую тему" : "Включить тёмную тему");
  }
}

/* ------------------------------ Лайфхаки и Топ-3 ------------------------------ */
const STUDENT_COVER_POOL = [
  { image: "assets/img/psu/campus-fountain.jpg", imagePosition: "center 55%" },
  { image: "assets/img/psu/ipf-1.jpg", imagePosition: "center 52%" },
  { image: "assets/img/psu/freshmen-day.jpg", imagePosition: "center 45%" },
  { image: "assets/img/psu/seminar-students.jpg", imagePosition: "center 35%" },
  { image: "assets/img/psu/campus-club.jpg", imagePosition: "center 35%" },
  { image: "assets/img/psu/study-2.jpg", imagePosition: "center 22%" }
];

function pickStudentCover(seed) {
  const str = String(seed || "");
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return STUDENT_COVER_POOL[hash % STUDENT_COVER_POOL.length];
}

function allLifehacks() {
  const approvedItems = getApprovedItems("lifehack").map((item) => {
    const topic = item.category && item.category !== "От студентов" ? ` · ${item.category}` : "";
    const cover = item.image ? { image: item.image, imagePosition: item.imagePosition || "center center" } : pickStudentCover(item.id || item.title);
    return {
      id: item.id, title: item.title, category: "От студентов", isStudent: true, isRemote: true, content: item.content,
      image: cover.image, imagePosition: cover.imagePosition,
      author: `Одобрено · студент ИПФ${topic}`, isPending: false, createdAt: (item.createdAt || "").slice(0, 10)
    };
  });
  const userItems = getPendingItems("lifehack").map((item) => {
    const topic = item.category && item.category !== "От студентов" ? ` · ${item.category}` : "";
    const cover = item.image ? { image: item.image, imagePosition: item.imagePosition || "center center" } : pickStudentCover(item.id || item.title);
    return {
      id: item.id, title: item.title, category: "От студентов", isStudent: true, content: item.content,
      image: cover.image, imagePosition: cover.imagePosition,
      author: `${item.author || "Студент ИПФ"}${topic}`, isPending: true, createdAt: item.createdAt
    };
  });
  return [...(DATA.lifehacks || []).map((item) => ({ ...item, isPending: false })), ...approvedItems, ...userItems];
}

function renderHomeTopLifehacks(animate = false) {
  const root = $("#homeTopLifehacks");
  if (!root) return;
  const likes = readStorage(STORAGE.likes, {});
  const ranked = allLifehacks()
    .map((item, idx) => ({
      item,
      idx,
      count: getLikeCount(`lifehack:${item.id}`, item.helpful, Boolean(likes[`lifehack:${item.id}`]))
    }))
    .sort((a, b) => (b.count - a.count) || (a.idx - b.idx))
    .slice(0, 3);

  root.innerHTML = ranked.length
    ? ranked.map((entry, pos) => {
        const cls = animate ? "top-lifehack-item remote-reveal" : "top-lifehack-item";
        const snippet = String(entry.item.content || "").trim();
        const shortText = snippet.length > 92 ? `${snippet.slice(0, 92).trim()}…` : snippet;
        return `<button class="${cls}" type="button" data-tab="lifehacks">
          <span class="top-rank">0${pos + 1}</span>
          <span class="top-lifehack-copy">
            <strong>${escapeHTML(entry.item.title)}</strong>
            <small>${escapeHTML(shortText)}</small>
          </span>
          <span class="top-like-pill${animate ? " stat-pop" : ""}">♥ ${entry.count}</span>
        </button>`;
      }).join("")
    : '<p class="muted small">Загружаем популярные лайфхаки…</p>';
}

function renderLifehackCard(item, likes, animateRemote = false) {
  const liked = Boolean(likes[`lifehack:${item.id}`]);
  const count = getLikeCount(`lifehack:${item.id}`, item.helpful, liked);
  const image = safeURL(item.image);
  const imgPos = item.imagePosition ? ` style="object-position: ${escapeHTML(item.imagePosition)};"` : "";
  const animClass = animateRemote && item.isRemote ? " remote-reveal" : "";
  return `<article class="content-card${animClass}">
    ${image ? `<img class="card-illustration" src="${escapeHTML(image)}" alt="" loading="lazy"${imgPos} onerror="this.remove()">` : `<div class="card-illustration" aria-hidden="true">✦</div>`}
    <div class="card-topline"><span class="card-category">${escapeHTML(item.category || "От студентов")}</span>${addPendingBadge(item.isPending, item)}</div>
    <h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.content)}</p>
    <div class="card-meta">${escapeHTML(item.author || "Студенческая подборка")}${item.createdAt ? ` · ${escapeHTML(item.createdAt)}` : ""}</div>
    <div class="card-actions"><button class="reaction-button ${liked ? "is-liked" : ""}" data-like="lifehack" data-id="${escapeHTML(item.id)}" aria-pressed="${liked}">♡ Полезно <b>${count}</b></button>${item.isPending ? `<button class="mini-button danger-mini" type="button" data-delete-submission="${escapeHTML(item.id || item.createdAt || "")}">Удалить</button>` : `<span class="muted">Совет</span>`}</div>
  </article>`;
}

function renderLifehacks(animateRemote = false) {
  const grid = $("#lifehacksGrid");
  if (!grid) return;
  const query = $("#lifehackSearch").value.trim().toLowerCase();
  const likes = readStorage(STORAGE.likes, {});
  const items = allLifehacks().filter((item) => {
    const matchCategory = state.lifehackCategory === "all"
      || (state.lifehackCategory === "От студентов" ? (item.isStudent || item.category === "От студентов") : item.category === state.lifehackCategory);
    const haystack = `${item.title} ${item.content} ${item.category} ${item.author || ""}`.toLowerCase();
    return matchCategory && haystack.includes(query);
  });

  if (!items.length) {
    grid.innerHTML = '<div class="empty-state"><strong>Пока ничего не найдено</strong>Попробуй изменить запрос или фильтр.</div>';
    return;
  }

  const orderedCategories = ["Учёба и пары", "Кампус и быт", "Актив и социализация", "От студентов"];
  const grouped = new Map();
  orderedCategories.forEach((cat) => grouped.set(cat, []));
  items.forEach((item) => {
    const cat = item.category || "От студентов";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(item);
  });

  const sections = [];
  grouped.forEach((groupItems, cat) => {
    if (!groupItems.length) return;
    sections.push(`<section class="lifehack-group">
      <div class="category-divider">
        <h2>${escapeHTML(cat)}</h2>
        <span class="category-divider-line" aria-hidden="true"></span>
        <span class="category-divider-count">${groupItems.length}</span>
      </div>
      <div class="card-grid">${groupItems.map((item) => renderLifehackCard(item, likes, animateRemote)).join("")}</div>
    </section>`);
  });

  grid.innerHTML = sections.join("");
}

function bindLifehacks() {
  $("#lifehackSearch")?.addEventListener("input", () => { renderLifehacks(); trackEvent("filter_lifehacks", { query: $("#lifehackSearch").value }); });
  $("#lifehackFilters")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-filter]");
    if (!chip) return;
    state.lifehackCategory = chip.dataset.filter;
    $$("[data-filter]", $("#lifehackFilters")).forEach((item) => item.classList.toggle("is-selected", item === chip));
    renderLifehacks();
    trackEvent("filter_lifehacks", { category: state.lifehackCategory });
  });
}

/* ------------------------------ Шаблоны ------------------------------ */
function populateTemplateSubjects() {
  const select = $("#templateSubject");
  if (!select) return;
  const subjects = [...new Set((DATA.templates || []).map((item) => item.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  select.innerHTML = '<option value="all">Все предметы</option>' + subjects.map((subject) => `<option value="${escapeHTML(subject)}">${escapeHTML(subject)}</option>`).join("");
}

function renderTemplates() {
  const grid = $("#templatesGrid");
  if (!grid) return;
  const search = $("#templateSearch").value.trim().toLowerCase();
  const subject = $("#templateSubject").value;
  const items = (DATA.templates || []).filter((item) => {
    const typeMatch = state.templateType === "all" || item.workType === state.templateType;
    const subjectMatch = subject === "all" || item.subject === subject;
    const textMatch = `${item.subject} ${item.title} ${item.workType}`.toLowerCase().includes(search);
    return typeMatch && subjectMatch && textMatch;
  });
  const approvedTemplates = getApprovedItems("template").map((item) => ({ id: item.id, title: item.title, content: item.content, related: item.related }));
  const pendingTemplates = getPendingItems("template").map((item) => ({ id: item.id, title: item.title, content: item.content, related: item.related }));
  const templateCards = items.map((item) => {
    const file = safeURL(item.fileUrl);
    const checklist = (item.checklist || []).map((line) => `<li>${escapeHTML(line)}</li>`).join("");
    return `<article class="content-card template-card">
      <div class="card-topline"><span class="card-category">${escapeHTML(item.workType)}</span><span class="muted">${escapeHTML(item.updatedAt || "")}</span></div>
      <h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.subject)}</p>
      <div class="format-hint">${escapeHTML(item.formattingHint || "Сверьте требования с методичкой преподавателя.")}</div>
      <button class="mini-button" type="button" data-toggle-checklist="${escapeHTML(item.id)}" aria-expanded="false">Показать чек-лист</button>
      <ul class="checklist" id="checklist-${escapeHTML(item.id)}">${checklist}</ul>
      <div class="card-link-row">${file ? `<a class="mini-button primary-mini" href="${escapeHTML(file)}" download data-download-template="${escapeHTML(item.id)}">Скачать файл ↓</a>` : `<span class="mini-button">Файл не указан</span>`}<button class="mini-button" type="button" data-copy-checklist="${escapeHTML(item.id)}">Скопировать чек-лист</button></div>
    </article>`;
  }).join("");
  const approvedTemplateCards = approvedTemplates.filter((item) => `${item.title} ${item.content} ${item.related}`.toLowerCase().includes(search)).map((item) => `<article class="content-card"><div class="card-topline"><span class="card-category">От студентов</span><span class="muted">Одобрено</span></div><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.content)}</p><div class="card-meta">${escapeHTML(item.related || "Шаблон / пожелание")}</div></article>`).join("");
  const pendingCards = pendingTemplates.filter((item) => `${item.title} ${item.content} ${item.related}`.toLowerCase().includes(search)).map((item) => `<article class="content-card"><div class="card-topline"><span class="card-category">Предложение студента</span><span class="moderation-label">На модерации</span></div><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.content)}</p><div class="card-meta">${escapeHTML(item.related || "Шаблон / пожелание")}</div><div class="card-actions"><span class="muted">Ваша запись</span><button class="mini-button danger-mini" type="button" data-delete-submission="${escapeHTML(item.id || "")}">Удалить</button></div></article>`).join("");
  grid.innerHTML = templateCards + approvedTemplateCards + pendingCards || '<div class="empty-state"><strong>Подходящих шаблонов нет</strong>Попробуй другой тип работы или поисковый запрос.</div>';
}

function bindTemplates() {
  $("#templateSearch")?.addEventListener("input", () => { renderTemplates(); trackEvent("filter_templates", { query: $("#templateSearch").value }); });
  $("#templateSubject")?.addEventListener("change", () => { renderTemplates(); trackEvent("filter_templates", { subject: $("#templateSubject").value }); });
  $("#templateTypeFilters")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-filter]");
    if (!chip) return;
    state.templateType = chip.dataset.filter;
    $$("[data-filter]", $("#templateTypeFilters")).forEach((item) => item.classList.toggle("is-selected", item === chip));
    renderTemplates();
    trackEvent("filter_templates", { workType: state.templateType });
  });
  $("#templatesGrid")?.addEventListener("click", async (event) => {
    const toggle = event.target.closest("[data-toggle-checklist]");
    if (toggle) {
      const target = $(`#checklist-${CSS.escape(toggle.dataset.toggleChecklist)}`);
      const opened = target?.classList.toggle("is-open");
      toggle.textContent = opened ? "Скрыть чек-лист" : "Показать чек-лист";
      toggle.setAttribute("aria-expanded", String(Boolean(opened)));
    }
    const copy = event.target.closest("[data-copy-checklist]");
    if (copy) {
      const item = (DATA.templates || []).find((row) => row.id === copy.dataset.copyChecklist);
      if (!item) return;
      const text = `${item.title}\n${(item.checklist || []).map((line) => `☐ ${line}`).join("\n")}`;
      await copyText(text, "Чек-лист скопирован");
    }
    const download = event.target.closest("[data-download-template]");
    if (download) trackEvent("template_download", { id: download.dataset.downloadTemplate });
  });
}

/* ------------------------------ Преподаватели ------------------------------ */
function allTeachers() {
  const approvedIds = new Set(REMOTE_APPROVED.map((item) => item.id).filter(Boolean));
  const approvedTips = getApprovedItems("teacherTip");
  const tips = readStorage(STORAGE.teacherTips, []).filter((tip) => !approvedIds.has(tip.id));
  return (DATA.teachers || []).filter((teacher) => !teacher._template && teacher.fullName).map((teacher) => ({
    ...teacher,
    lifehacks: [...(teacher.lifehacks || []), ...approvedTips.filter((tip) => tip.related === teacher.fullName).map((tip) => tip.content)],
    userTips: tips.filter((tip) => tip.related === teacher.fullName)
  }));
}

function populateTeacherDepartments() {
  const select = $("#teacherDepartment");
  if (!select) return;
  const departments = [...new Set((DATA.teachers || []).map((item) => item.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  select.innerHTML = '<option value="all">Все кафедры</option>' + departments.map((department) => `<option value="${escapeHTML(department)}">${escapeHTML(department)}</option>`).join("");
}

function renderTeachers() {
  const grid = $("#teachersGrid");
  if (!grid) return;
  const query = $("#teacherSearch").value.trim().toLowerCase();
  const department = $("#teacherDepartment").value;
  const items = allTeachers().filter((teacher) => {
    const text = `${teacher.fullName} ${teacher.department} ${(teacher.subjects || []).join(" ")}`.toLowerCase();
    return (department === "all" || teacher.department === department) && text.includes(query);
  });
  const pendingTips = getPendingItems("teacherTip").filter((item) => !items.some((teacher) => teacher.fullName === item.related)).map((item) => ({ id: item.id, title: item.title, related: item.related, content: item.content }));
  const teacherCards = items.map((teacher) => {
    const image = safeURL(teacher.photo);
    const initials = teacher.fullName.split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("");
    const subjects = (teacher.subjects || []).map(escapeHTML).join(", ") || "Дисциплины пока не добавлены.";
    const builtInTips = (teacher.lifehacks || []).map((tip) => `<li>${escapeHTML(tip)}</li>`);
    const userTipsHtml = (teacher.userTips || []).map((tip) => `<li class="teacher-tip-user"><span>${escapeHTML(tip.content)}</span><button class="inline-delete-btn" type="button" data-delete-submission="${escapeHTML(tip.id || tip.createdAt || "")}" title="Удалить этот совет" aria-label="Удалить этот совет">✕</button></li>`);
    const allTipItems = [...builtInTips, ...userTipsHtml];
    const tips = allTipItems.length ? `<div class="teacher-tips"><strong>Лайфхаки для студентов</strong><ul>${allTipItems.join("")}</ul></div>` : "";
    return `<article class="content-card">
      <div class="teacher-head">
        <div class="teacher-photo">${image ? `<img src="${escapeHTML(image)}" alt="Фото: ${escapeHTML(teacher.fullName)}" loading="lazy" onerror="this.parentElement.textContent='${escapeHTML(initials)}'">` : escapeHTML(initials)}</div>
        <div class="teacher-head-info">
          <span class="card-category">${escapeHTML(teacher.department)}</span>
          <h3>${escapeHTML(teacher.fullName)}</h3>
        </div>
      </div>
      <p class="teacher-subjects"><strong>Дисциплины:</strong> ${subjects}</p>
      ${teacher.description ? `<p>${escapeHTML(teacher.description)}</p>` : ""}${tips}
      <div class="card-link-row"><button class="mini-button primary-mini" data-teacher-tip="${escapeHTML(teacher.fullName)}">Добавить лайфхак</button></div>
    </article>`;
  }).join("");
  const tipCards = pendingTips.map((tip) => `<article class="content-card"><div class="card-topline"><span class="card-category">Лайфхак по преподавателю</span><span class="moderation-label">На модерации</span></div><h3>${escapeHTML(tip.title)}</h3><p><strong>К кому относится:</strong> ${escapeHTML(tip.related || "Не указано")}</p><p>${escapeHTML(tip.content)}</p><div class="card-actions"><span class="muted">Ваша запись</span><button class="mini-button danger-mini" type="button" data-delete-submission="${escapeHTML(tip.id || "")}">Удалить</button></div></article>`).join("");
  grid.innerHTML = teacherCards + tipCards || '<div class="empty-state"><strong>Проверенные карточки пока не добавлены</strong>Шаблоны кафедр не отображаются как реальные преподаватели. Добавьте подтверждённые ФИО, дисциплины и ссылки в data/teachers.json или запустите parse_teachers.py.</div>';
}

function bindTeachers() {
  $("#teacherSearch")?.addEventListener("input", () => { renderTeachers(); trackEvent("filter_teachers", { query: $("#teacherSearch").value }); });
  $("#teacherDepartment")?.addEventListener("change", () => { renderTeachers(); trackEvent("filter_teachers", { department: $("#teacherDepartment").value }); });
  $("#teachersGrid")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-teacher-tip]");
    if (!button) return;
    $("#contributionType").value = "teacherTip";
    selectTeacherForTip(button.dataset.teacherTip);
    openTab("contribute");
    $("#contributionContent")?.focus();
  });
  $("[data-prefill-teacher]")?.addEventListener("click", () => {
    $("#contributionType").value = "teacherTip";
    openTab("contribute");
    $("#teacherPickerSearch")?.focus();
  });
}

/* ------------------------------ Места и блюда ------------------------------ */
function allSpots() {
  const approvedSpots = getApprovedItems("spot").map((item) => ({
    id: item.id, name: item.title, kind: item.related || "Место / блюдо", description: item.content,
    price: item.price === "" || item.price === null || item.price === undefined ? null : Number(item.price),
    budget: item.price !== "" && item.price !== null && item.price !== undefined && Number(item.price) <= 350,
    image: item.image || "assets/img/spots/tea-pastry.jpg", imagePosition: "center 55%",
    wishes: [], isPending: false
  }));
  const additions = getPendingItems("spot").map((item) => {
    const hasPrice = item.price !== undefined && item.price !== null && item.price !== "";
    return {
      id: item.id, name: item.title, kind: item.related || "Место / блюдо", description: item.content,
      price: hasPrice ? Number(item.price) : null, budget: hasPrice && Number(item.price) <= 350,
      image: item.image || "assets/img/spots/tea-pastry.jpg", imagePosition: "center 55%",
      wishes: [], isPending: true
    };
  });
  return [...(DATA.spots || []).map((item) => ({ ...item, isPending: false })), ...approvedSpots, ...additions];
}

function renderSpots() {
  const onlyBudget = $("#budgetOnly")?.checked || false;
  const items = allSpots().filter((item) => !onlyBudget || item.budget === true);
  const grid = $("#spotsGrid");
  grid.innerHTML = items.length ? items.map((item) => {
    const price = item.price === null || item.price === undefined ? "Цена уточняется" : `${Number(item.price).toLocaleString("ru-RU")} ₽`;
    const status = item.isPending ? addPendingBadge(true, item) : item.isTemplate ? '<span class="moderation-label">Пример · проверить</span>' : "";
    const priceLabel = item.isTemplate && item.price !== null && item.price !== undefined ? `Примерно: ${price}` : price;
    const image = safeURL(item.image);
    const imgPos = item.imagePosition ? ` style="object-position: ${escapeHTML(item.imagePosition)};"` : "";
    const media = image
      ? `<img class="card-illustration" src="${escapeHTML(image)}" alt="${escapeHTML(item.name)}" loading="lazy"${imgPos} onerror="this.remove()">`
      : `<div class="card-illustration" aria-hidden="true">${item.kind === "Кофейня" ? "☕" : item.kind === "Столовая" ? "♨" : "🥪"}</div>`;
    return `<article class="content-card">${media}<div class="card-topline"><span class="card-category">${escapeHTML(item.kind || "Место")}</span>${status}</div><h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.description)}</p><div class="card-meta"><strong>${priceLabel}</strong>${item.budget === true ? " · Бюджетно" : ""}</div>${item.isPending ? `<div class="card-actions"><span class="muted">Ваша запись</span><button class="mini-button danger-mini" type="button" data-delete-submission="${escapeHTML(item.id || "")}">Удалить</button></div>` : ""}</article>`;
  }).join("") : '<div class="empty-state"><strong>Бюджетные варианты ещё не добавлены</strong>Сними фильтр или предложи проверенное место.</div>';
  const wishes = allSpots().flatMap((item) => (item.wishes || []).map((wish) => ({ name: item.name, wish })));
  $("#spotWishes").innerHTML = wishes.length ? wishes.map((entry) => `<div class="wish-item"><strong>${escapeHTML(entry.name)}</strong>${escapeHTML(entry.wish)}</div>`).join("") : '<div class="empty-state">Пожеланий пока нет.</div>';
}

function bindSpots() {
  $("#budgetOnly")?.addEventListener("change", () => { renderSpots(); trackEvent("filter_spots", { budgetOnly: $("#budgetOnly").checked }); });
  $("[data-prefill-spot]")?.addEventListener("click", () => { $("#contributionType").value = "spot"; openTab("contribute"); });
}

/* ------------------------------ Словарик и этапы ------------------------------ */
function populateGlossaryCategories() {
  const select = $("#glossaryCategory");
  const categories = [...new Set((DATA.glossary || []).map((item) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  select.innerHTML = '<option value="all">Все категории</option>' + categories.map((item) => `<option value="${escapeHTML(item)}">${escapeHTML(item)}</option>`).join("");
}

function renderGlossary() {
  const query = $("#glossarySearch").value.trim().toLowerCase();
  const category = $("#glossaryCategory").value;
  const approvedGlossary = getApprovedItems("glossary").map((item) => ({ id: item.id, term: item.title, category: item.category || "От студентов", definition: item.content, isPending: false }));
  const pendingGlossary = getPendingItems("glossary").map((item) => ({ id: item.id, term: item.title, category: item.category || "От студентов", definition: item.content, isPending: true }));
  const items = [...(DATA.glossary || []), ...approvedGlossary, ...pendingGlossary].filter((item) => {
    return (category === "all" || item.category === category) && `${item.term} ${item.definition} ${item.category}`.toLowerCase().includes(query);
  });
  $("#glossaryGrid").innerHTML = items.length ? items.map((item) => `<details class="glossary-item"><summary>${escapeHTML(item.term)}<span class="glossary-category">${escapeHTML(item.category || "Термин")}${item.isPending ? " · на модерации" : ""}</span></summary><p>${escapeHTML(item.definition)}</p>${item.isPending ? `<div class="card-actions"><span class="muted">Ваша запись</span><button class="mini-button danger-mini" type="button" data-delete-submission="${escapeHTML(item.id || "")}">Удалить</button></div>` : ""}</details>`).join("") : '<div class="empty-state"><strong>Термин не найден</strong>Попробуй другое слово.</div>';
}

function renderMilestones() {
  const progress = readStorage(STORAGE.milestones, {});
  $("#milestonesTimeline").innerHTML = (DATA.milestones || []).map((item, index) => `<article class="timeline-item"><div class="timeline-marker">${String(index + 1).padStart(2, "0")}</div><div class="timeline-content"><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.period || "")}${item.description ? ` · ${escapeHTML(item.description)}` : ""}</p><div class="milestone-checks">${(item.checklist || []).map((task, taskIndex) => {
    const key = `${item.id}:${taskIndex}`;
    const checked = Boolean(progress[key]);
    return `<label><input type="checkbox" data-milestone="${escapeHTML(key)}" ${checked ? "checked" : ""}><span>${escapeHTML(task)}</span></label>`;
  }).join("")}</div></div></article>`).join("");
}

function bindGlossary() {
  $("#glossarySearch")?.addEventListener("input", () => { renderGlossary(); trackEvent("filter_glossary", { query: $("#glossarySearch").value }); });
  $("#glossaryCategory")?.addEventListener("change", () => { renderGlossary(); trackEvent("filter_glossary", { category: $("#glossaryCategory").value }); });
  $("#milestonesTimeline")?.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-milestone]");
    if (!checkbox) return;
    const progress = readStorage(STORAGE.milestones, {});
    progress[checkbox.dataset.milestone] = checkbox.checked;
    writeStorage(STORAGE.milestones, progress);
  });
}

/* ------------------------------ Материалы студентов ------------------------------ */
function selectTeacherForTip(fullName) {
  const hidden = $("#selectedTeacherInput");
  if (hidden) hidden.value = fullName || "";
  $$(".teacher-pick-card").forEach((card) => {
    card.classList.toggle("is-selected", card.dataset.pickTeacher === fullName);
    card.setAttribute("aria-pressed", String(card.dataset.pickTeacher === fullName));
  });
}

function renderTeacherPicker() {
  const grid = $("#teacherPickerGrid");
  if (!grid) return;
  const query = ($("#teacherPickerSearch")?.value || "").trim().toLowerCase();
  const selected = $("#selectedTeacherInput")?.value || "";
  const teachers = (DATA.teachers || []).filter((t) => !t._template && t.fullName && `${t.fullName} ${t.department || ""}`.toLowerCase().includes(query));
  grid.innerHTML = teachers.length
    ? teachers.map((t) => {
        const img = safeURL(t.photo);
        const initials = t.fullName.split(/\s+/).slice(0, 2).map((p) => p[0] || "").join("");
        const active = selected === t.fullName;
        return `<button class="teacher-pick-card ${active ? "is-selected" : ""}" type="button" data-pick-teacher="${escapeHTML(t.fullName)}" aria-pressed="${active}">
          <span class="teacher-pick-photo">${img ? `<img src="${escapeHTML(img)}" alt="${escapeHTML(t.fullName)}" loading="lazy" onerror="this.parentElement.textContent='${escapeHTML(initials)}'">` : escapeHTML(initials)}</span>
          <span class="teacher-pick-info"><strong>${escapeHTML(t.fullName)}</strong><small>${escapeHTML(t.department || "")}</small></span>
        </button>`;
      }).join("")
    : '<p class="muted small">Преподаватель не найден.</p>';
}

function updateContributionFormFields() {
  const type = $("#contributionType")?.value || "lifehack";
  const teacherGroup = $("#teacherPickerGroup");
  const titleGroup = $("#titleFieldGroup");
  const categoryGroup = $("#categoryFieldGroup");
  const titleInput = $("#contributionTitle");
  const titleLabel = $("#titleFieldLabel");
  const contentLabel = $("#contentFieldLabel");
  const contentInput = $("#contributionContent");
  if (!titleInput || !contentInput) return;

  if (teacherGroup) teacherGroup.hidden = type !== "teacherTip";
  if (categoryGroup) categoryGroup.hidden = type !== "lifehack";

  if (type === "teacherTip") {
    if (titleGroup) titleGroup.hidden = true;
    titleInput.required = false;
    contentLabel.textContent = "Краткий совет по преподавателю *";
    contentInput.placeholder = "Как проходят пары, на что обращает внимание на зачёте...";
    renderTeacherPicker();
  } else if (type === "spot") {
    if (titleGroup) titleGroup.hidden = false;
    titleInput.required = false;
    titleLabel.textContent = "Название места (необязательно)";
    titleInput.placeholder = "Например: Столовая во 2 корпусе или кофейня рядом";
    contentLabel.textContent = "Что посоветуешь? *";
    contentInput.placeholder = "Что вкусного и недорогого взять, когда меньше очередь...";
  } else if (type === "glossary") {
    if (titleGroup) titleGroup.hidden = false;
    titleInput.required = true;
    titleLabel.textContent = "Термин *";
    titleInput.placeholder = "Например: Коллоквиум или БРС";
    contentLabel.textContent = "Простое объяснение *";
    contentInput.placeholder = "Объясни своими словами для первокурсника...";
  } else if (type === "template") {
    if (titleGroup) titleGroup.hidden = false;
    titleInput.required = true;
    titleLabel.textContent = "Какой шаблон нужен или что поправить? *";
    titleInput.placeholder = "Например: Шаблон титульника кафедры истории";
    contentLabel.textContent = "Подробности *";
    contentInput.placeholder = "Что именно добавить или изменить в шаблонах...";
  } else {
    if (titleGroup) titleGroup.hidden = false;
    titleInput.required = true;
    titleLabel.textContent = "Заголовок *";
    titleInput.placeholder = "Коротко: о чём лайфхак";
    contentLabel.textContent = "Описание совета *";
    contentInput.placeholder = "Расскажи подробнее, чем этот совет поможет первокурснику...";
  }
}

function buildContributionPayload(form) {
  const formData = new FormData(form);
  const now = new Date();
  const type = String(formData.get("type") || "lifehack");
  const related = String(formData.get("related") || "").trim();
  let title = String(formData.get("title") || "").trim();
  const content = String(formData.get("content") || "").trim();
  if (type === "teacherTip" && !title) {
    title = related ? `Совет: ${related}` : "Совет по преподавателю";
  } else if (type === "spot" && !title) {
    title = content.split(/\r?\n/)[0].slice(0, 60) || "Совет по столовой";
  }
  return {
    id: `student-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    title,
    category: type === "lifehack" ? String(formData.get("category") || "От студентов") : "От студентов",
    related: type === "teacherTip" ? related : "",
    content,
    contact: String(formData.get("contact") || "").trim(),
    author: "Предложение студента",
    status: "pending",
    createdAt: now.toISOString()
  };
}

function contributionForLocalRender(payload) {
  const submissions = readStorage(STORAGE.submissions, []);
  submissions.unshift(payload);
  writeStorage(STORAGE.submissions, submissions.slice(0, 100));
  if (payload.type === "teacherTip") {
    const tips = readStorage(STORAGE.teacherTips, []);
    tips.unshift({ ...payload, related: payload.related });
    writeStorage(STORAGE.teacherTips, tips.slice(0, 100));
  }
  if (payload.type === "lifehack") renderLifehacks();
  if (payload.type === "quote") renderQuotes();
  if (payload.type === "spot") renderSpots();
  if (payload.type === "teacherTip") renderTeachers();
  if (payload.type === "glossary") renderGlossary();
  if (payload.type === "template") renderTemplates();
  renderSubmissionHistory();
}

function deleteSubmission(key) {
  if (!key) return;
  const match = (item) => (item.id || item.createdAt || "") !== key;
  const submissions = readStorage(STORAGE.submissions, []).filter(match);
  const tips = readStorage(STORAGE.teacherTips, []).filter(match);
  writeStorage(STORAGE.submissions, submissions);
  writeStorage(STORAGE.teacherTips, tips);
  renderHomeTopLifehacks();
  renderLifehacks();
  renderTemplates();
  renderTeachers();
  renderSpots();
  renderGlossary();
  renderSubmissionHistory();
  renderStatsSection();
  showToast("Запись удалена");
}

function clearAllSubmissions() {
  writeStorage(STORAGE.submissions, []);
  writeStorage(STORAGE.teacherTips, []);
  renderHomeTopLifehacks();
  renderLifehacks();
  renderTemplates();
  renderTeachers();
  renderSpots();
  renderGlossary();
  renderSubmissionHistory();
  renderStatsSection();
  showToast("Все ваши отправки очищены");
}

function deleteBugReport(key) {
  if (!key) return;
  const reports = readStorage(STORAGE.bugReports, []).filter((item) => (item.id || item.createdAt || "") !== key);
  writeStorage(STORAGE.bugReports, reports);
  renderBugHistory();
  renderStatsSection();
  showToast("Обращение удалено");
}

function clearAllBugReports() {
  writeStorage(STORAGE.bugReports, []);
  renderBugHistory();
  renderStatsSection();
  showToast("История обращений очищена");
}

function bindDeletionActions() {
  document.addEventListener("click", (event) => {
    const delSub = event.target.closest("[data-delete-submission]");
    if (delSub) {
      deleteSubmission(delSub.dataset.deleteSubmission);
      return;
    }
    if (event.target.closest("[data-clear-submissions]")) {
      clearAllSubmissions();
      return;
    }
    const delBug = event.target.closest("[data-delete-bug]");
    if (delBug) {
      deleteBugReport(delBug.dataset.deleteBug);
      return;
    }
    if (event.target.closest("[data-clear-bugs]")) {
      clearAllBugReports();
    }
  });
}

function renderSubmissionHistory() {
  const root = $("#mySubmissions");
  const items = readStorage(STORAGE.submissions, []);
  if (!root) return;
  const clearBtn = items.length ? `<button class="mini-button danger-mini" type="button" data-clear-submissions>Очистить все</button>` : "";
  const list = items.length
    ? items.map((item) => {
        const key = item.id || item.createdAt || "";
        const info = getSubmissionStatusInfo(item);
        return `<div class="history-item history-item-row"><div><strong>${escapeHTML(item.title)}</strong><span><span class="status-badge ${info.cls}">${info.label}</span> · ${new Date(item.createdAt).toLocaleDateString("ru-RU")}</span></div><button class="inline-delete-btn" type="button" data-delete-submission="${escapeHTML(key)}" title="Удалить запись" aria-label="Удалить запись">✕</button></div>`;
      }).join("")
    : '<p class="muted small">Пока ничего не отправлено.</p>';
  root.innerHTML = `<div class="history-head"><h4>Мои отправки · ${items.length}</h4>${clearBtn}</div>${list}`;
}

function bindContributionForm() {
  const form = $("#contributionForm");
  const typeSelect = $("#contributionType");
  typeSelect?.addEventListener("change", updateContributionFormFields);
  $("#teacherPickerSearch")?.addEventListener("input", renderTeacherPicker);
  $("#teacherPickerGrid")?.addEventListener("click", (event) => {
    const card = event.target.closest("[data-pick-teacher]");
    if (!card) return;
    selectTeacherForTip(card.dataset.pickTeacher);
  });
  let isSubmitting = false;
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const status = $("#contributionStatus");
    if (typeSelect?.value === "teacherTip" && !$("#selectedTeacherInput")?.value) {
      setFormStatus(status, "Выбери преподавателя из списка выше.", true);
      $("#teacherPickerSearch")?.focus();
      return;
    }
    if (!form.reportValidity()) return;
    isSubmitting = true;
    const submitBtn = form.querySelector('button[type="submit"]');
    const originalBtnText = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Отправляем…";
    }
    try {
      const payload = buildContributionPayload(form);
      state.lastContributionPayload = payload;
      contributionForLocalRender(payload);
      if (REMOTE_STATS) REMOTE_STATS.totalSubmissions = Number(REMOTE_STATS.totalSubmissions || 0) + 1;
      trackEvent("content_submission", { type: payload.type });
      const result = await postWebhook(CONFIG.CONTENT_WEBHOOK_URL || CONFIG.APPS_SCRIPT_URL, payload);
      if (result.sent) setFormStatus(status, "Отправлено в Telegram-бот на проверку! Статус обновится в списке справа.");
      else if (result.reason === "not_configured") setFormStatus(status, "Сохранено локально.");
      else setFormStatus(status, "Сохранено локально, но сервер сейчас не ответил. Попробуй чуть позже.", true);
      form.reset();
      selectTeacherForTip("");
      updateContributionFormFields();
      renderStatsSection();
    } finally {
      isSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText || "Отправить материал";
      }
    }
  });
  updateContributionFormFields();
  renderSubmissionHistory();
}

/* ------------------------------ Баг-репорты ------------------------------ */
function openReport() {
  openTab("support");
  $("#bugReportForm [name='title']")?.focus({ preventScroll: true });
}

function buildBugPayload(form) {
  const data = new FormData(form);
  const now = new Date();
  const title = String(data.get("title") || "").trim();
  return {
    id: `bug-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    kind: title,
    section: "Сайт",
    description: String(data.get("description") || "").trim(),
    contact: String(data.get("contact") || "").trim(),
    createdAt: now.toISOString(),
    status: "new"
  };
}

function renderBugHistory() {
  const root = $("#bugHistory");
  const items = readStorage(STORAGE.bugReports, []);
  if (!root) return;
  const clearBtn = items.length ? `<button class="mini-button danger-mini" type="button" data-clear-bugs>Очистить все</button>` : "";
  const list = items.length
    ? items.map((item) => {
        const key = item.id || item.createdAt || "";
        const info = getBugStatusInfo(item);
        const title = item.title || item.kind || "Баг-репорт";
        return `<div class="history-item history-item-row"><div><strong>${escapeHTML(title)}</strong><span><span class="status-badge ${info.cls}">${info.label}</span> · ${new Date(item.createdAt).toLocaleString("ru-RU")}</span></div><button class="inline-delete-btn" type="button" data-delete-bug="${escapeHTML(key)}" title="Удалить обращение" aria-label="Удалить обращение">✕</button></div>`;
      }).join("")
    : '<p class="muted small">Отправленных обращений пока нет.</p>';
  root.innerHTML = `<div class="history-head"><h4>Мои баг-репорты · ${items.length}</h4>${clearBtn}</div>${list}`;
}

function bindBugForm() {
  $$("[data-open-report]").forEach((button) => button.addEventListener("click", openReport));
  const form = $("#bugReportForm");
  let isBugSubmitting = false;
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isBugSubmitting) return;
    if (!form.reportValidity()) return;
    isBugSubmitting = true;
    const submitBtn = form.querySelector('button[type="submit"]');
    const originalBtnText = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Отправляем…";
    }
    try {
      const payload = buildBugPayload(form);
      state.lastBugPayload = payload;
      const reports = readStorage(STORAGE.bugReports, []);
      reports.unshift(payload);
      writeStorage(STORAGE.bugReports, reports.slice(0, 100));
      renderBugHistory();
      trackEvent("bug_report_submission", { title: payload.title });
      const result = await postWebhook(CONFIG.BUG_WEBHOOK_URL || CONFIG.APPS_SCRIPT_URL, payload);
      if (result.sent) setFormStatus($("#bugStatus"), "Баг-репорт отправлен разработчикам в Telegram-бот!");
      else if (result.reason === "not_configured") setFormStatus($("#bugStatus"), "Обращение сохранено локально.");
      else setFormStatus($("#bugStatus"), "Обращение сохранено локально, но сервер сейчас не ответил.", true);
      form.reset();
      renderStatsSection();
    } finally {
      isBugSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText || "Отправить баг";
      }
    }
  });
  renderBugHistory();
}

/* ------------------------------ Поделиться и QR ------------------------------ */
function getShareURL() {
  return window.location.href.split("#")[0];
}

function getChatPost() {
  return `Ребят, собрал(и) полезный навигатор для первокурсников ИПФ ПГНИУ 👇\n\n${CONFIG.SHARE_TEXT}\n${getShareURL()}`;
}

function openShareModal() {
  const modal = $("#shareModal");
  modal.hidden = false;
  $("#shareUrl").value = getShareURL();
  const encodedURL = encodeURIComponent(getShareURL());
  const encodedTitle = encodeURIComponent(CONFIG.SITE_TITLE);
  $("#shareTelegram").href = `https://t.me/share/url?url=${encodedURL}&text=${encodeURIComponent(CONFIG.SHARE_TEXT)}`;
  $("#shareVK").href = `https://vk.com/share.php?url=${encodedURL}&title=${encodedTitle}&comment=${encodeURIComponent(CONFIG.SHARE_TEXT)}`;
  document.body.style.overflow = "hidden";
  renderQRCode();
  trackEvent("share_open");
  $("[data-close-modal]")?.focus();
}

function closeShareModal() {
  $("#shareModal").hidden = true;
  document.body.style.overflow = "";
}

async function copyText(text, successMessage = "Скопировано") {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const success = document.execCommand("copy");
      textarea.remove();
      if (!success) throw new Error("execCommand copy failed");
    }
    showToast(successMessage);
    return true;
  } catch (error) {
    console.warn("Не удалось скопировать текст:", error);
    showToast("Не удалось скопировать автоматически. Выдели ссылку и скопируй вручную.");
    return false;
  }
}

function loadQRCodeLibrary() {
  if (window.QRCode) return Promise.resolve(true);
  if (state.qrLoader) return state.qrLoader;
  if (!navigator.onLine) return Promise.resolve(false);
  state.qrLoader = new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = CONFIG.QR_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.QRCode));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
  return state.qrLoader;
}

async function renderQRCode() {
  const box = $("#qrBox");
  const fallback = $("#qrFallback");
  if (!box) return;
  box.innerHTML = '<span class="qr-placeholder">QR</span>';
  const loaded = await loadQRCodeLibrary();
  if (!loaded || !window.QRCode) {
    fallback.textContent = "Для QR требуется интернет. Скопируй ссылку выше — она доступна и без генератора.";
    return;
  }
  try {
    const canvas = document.createElement("canvas");
    await window.QRCode.toCanvas(canvas, getShareURL(), { width: 100, margin: 1, errorCorrectionLevel: "M" });
    box.innerHTML = "";
    box.appendChild(canvas);
    fallback.textContent = "Открой камеру телефона и наведи на код.";
  } catch (error) {
    console.warn("QR-код не создан", error);
    fallback.textContent = "Не удалось создать QR-код. Используй копирование ссылки.";
  }
}

function bindShare() {
  $$('[data-open-share]').forEach((button) => button.addEventListener("click", openShareModal));
  $$("[data-close-modal]").forEach((button) => button.addEventListener("click", closeShareModal));
  $("#shareModal")?.addEventListener("click", (event) => { if (event.target === $("#shareModal")) closeShareModal(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#shareModal").hidden) closeShareModal(); });
  $("#copySiteUrl")?.addEventListener("click", async () => {
    const copied = await copyText(getShareURL(), "Ссылка скопирована");
    setFormStatus($("#shareStatus"), copied ? "Ссылка скопирована" : "Скопируй ссылку вручную из поля.", !copied);
    trackEvent("share_copy_url");
  });
  $("#copyChatPost")?.addEventListener("click", async () => {
    const copied = await copyText(getChatPost(), "Пост для чата скопирован");
    setFormStatus($("#shareStatus"), copied ? "Текст для чата скопирован" : "Не удалось скопировать текст.", !copied);
    trackEvent("share_copy_chat_post");
  });
  $("#nativeShare")?.addEventListener("click", async () => {
    const shareData = { title: CONFIG.SITE_TITLE, text: CONFIG.SHARE_TEXT, url: getShareURL() };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
        trackEvent("share_native");
      } catch (error) {
        if (error.name !== "AbortError") showToast("Системное меню поделиться недоступно в этом браузере.");
      }
    } else {
      await copyText(getChatPost(), "Текст для чата скопирован");
    }
  });
  $("#shareTelegram")?.addEventListener("click", () => trackEvent("share_telegram"));
  $("#shareVK")?.addEventListener("click", () => trackEvent("share_vk"));
}

/* ------------------------------ Реакции и статистика ------------------------------ */
const globalLikes = {};

function applyRemotePayload(payload) {
  if (!payload) return false;
  if (payload.likes) {
    Object.entries(payload.likes).forEach(([k, v]) => { globalLikes[k] = Number(v || 0); });
  }
  if (payload.stats && typeof payload.stats === "object") {
    REMOTE_STATS = {
      totalLikes: Number(payload.stats.totalLikes || 0),
      totalViews: Number(payload.stats.totalViews || 0),
      totalDownloads: Number(payload.stats.totalDownloads || 0),
      totalSubmissions: Number(payload.stats.totalSubmissions || 0)
    };
  }
  if (Array.isArray(payload.approved)) {
    REMOTE_APPROVED.splice(0, REMOTE_APPROVED.length, ...payload.approved);
  }
  if (payload.submissionStatuses) {
    Object.assign(REMOTE_SUBMISSION_STATUSES, payload.submissionStatuses);
  }
  if (payload.bugStatuses) {
    Object.assign(REMOTE_BUG_STATUSES, payload.bugStatuses);
  }
  return Boolean(payload.likes || payload.stats);
}

function restoreRemoteCache() {
  try {
    const raw = sessionStorage.getItem(STORAGE.remoteCache);
    if (!raw) return false;
    const cached = JSON.parse(raw);
    return applyRemotePayload(cached);
  } catch {
    return false;
  }
}

function saveRemoteCache(payload) {
  try {
    sessionStorage.setItem(STORAGE.remoteCache, JSON.stringify(payload));
  } catch {}
}

async function loadGlobalLikes() {
  if (CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY) {
    try {
      const res = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/reactions?select=key,count`, {
        headers: {
          apikey: CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`
        }
      });
      if (res.ok) {
        const rows = await res.json();
        rows.forEach((row) => { globalLikes[row.key] = Number(row.count || 0); });
        return true;
      }
    } catch (err) {
      console.warn("Не удалось загрузить общие лайки из Supabase:", err);
    }
  }
  if (CONFIG.APPS_SCRIPT_URL) {
    try {
      const sep = CONFIG.APPS_SCRIPT_URL.includes("?") ? "&" : "?";
      const bust = Date.now();
      let res = await fetch(`${CONFIG.APPS_SCRIPT_URL}${sep}action=public&_t=${bust}`);
      if (res.ok) {
        const payload = await res.json();
        if (applyRemotePayload(payload)) {
          saveRemoteCache(payload);
          lastRemoteSyncAt = Date.now();
          return true;
        }
      }
      res = await fetch(`${CONFIG.APPS_SCRIPT_URL}${sep}action=likes&_t=${bust}`);
      if (res.ok) {
        const payload = await res.json();
        if (payload && payload.likes) {
          Object.entries(payload.likes).forEach(([k, v]) => { globalLikes[k] = Number(v || 0); });
          lastRemoteSyncAt = Date.now();
          return true;
        }
      }
    } catch (err) {
      console.warn("Не удалось загрузить общие данные из Google Apps Script:", err);
    }
  }
  return false;
}

function renderRemoteSections(animate = false) {
  renderHomeTopLifehacks(animate);
  renderLifehacks(animate);
  renderTemplates();
  renderTeachers();
  renderSpots();
  renderGlossary();
  renderSubmissionHistory();
  renderBugHistory();
  renderStatsSection(animate);
}

async function refreshRemoteDataIfStale() {
  if (!CONFIG.APPS_SCRIPT_URL && !CONFIG.SUPABASE_URL) return;
  if (Date.now() - lastRemoteSyncAt < 15000) return;
  const ok = await loadGlobalLikes();
  if (ok) renderRemoteSections(true);
}

async function syncGlobalLike(key, delta) {
  if (CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY) {
    try {
      const res = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/bump_reaction`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`
        },
        body: JSON.stringify({ reaction_key: key, delta })
      });
      if (res.ok) {
        const updated = await res.json();
        if (typeof updated === "number") globalLikes[key] = updated;
        return;
      }
    } catch (err) {
      console.warn("Не удалось обновить лайк в Supabase:", err);
    }
  }
  if (CONFIG.APPS_SCRIPT_URL) {
    try {
      const res = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "like", key, delta })
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data?.count === "number") globalLikes[key] = data.count;
      }
    } catch (err) {
      console.warn("Не удалось обновить лайк в Google Apps Script:", err);
    }
  }
}

function getLikeCount(key, baseCount = 0, isLikedLocally = false) {
  if (key in globalLikes) return Math.max(0, globalLikes[key]);
  return Number(baseCount || 0) + (isLikedLocally ? 1 : 0);
}

function collectAnalyticsSnapshot() {
  const likes = readStorage(STORAGE.likes, {});
  const analytics = readStorage(STORAGE.analytics, { tabViews: {}, downloads: {}, totalEvents: 0 });
  const submissions = readStorage(STORAGE.submissions, []);
  const bugReports = readStorage(STORAGE.bugReports, []);

  const rows = [];
  allLifehacks().forEach((item) => {
    const key = `lifehack:${item.id}`;
    rows.push({
      type: "Лайфхак",
      id: item.id,
      title: item.title,
      category: item.category || "От студентов",
      count: getLikeCount(key, item.helpful, Boolean(likes[key]))
    });
  });
  rows.sort((a, b) => b.count - a.count);

  const visibleLikes = rows.reduce((sum, r) => sum + r.count, 0);
  const localTabViews = Object.values(analytics.tabViews || {}).reduce((sum, n) => sum + Number(n || 0), 0);
  const localDownloads = Object.values(analytics.downloads || {}).reduce((sum, n) => sum + Number(n || 0), 0);
  const remoteLikes = REMOTE_STATS ? Number(REMOTE_STATS.totalLikes || 0) : Object.values(globalLikes).reduce((s, n) => s + Number(n || 0), 0);

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalLikes: Math.max(visibleLikes, remoteLikes),
      totalTabViews: REMOTE_STATS ? Number(REMOTE_STATS.totalViews || 0) : localTabViews,
      totalDownloads: REMOTE_STATS ? Number(REMOTE_STATS.totalDownloads || 0) : localDownloads,
      submissionsCount: REMOTE_STATS ? Math.max(Number(REMOTE_STATS.totalSubmissions || 0), submissions.length) : submissions.length,
      bugReportsCount: bugReports.length
    },
    topItems: rows
  };
}

function renderStatsSection(animate = false) {
  const grid = $("#statsSummaryGrid");
  const tableWrap = $("#statsTopTable");
  if (!grid || !tableWrap) return;

  const snap = collectAnalyticsSnapshot();
  const cardCls = animate ? "stat-card remote-reveal" : "stat-card";
  const numCls = animate ? " class=\"stat-pop\"" : "";

  grid.innerHTML = [
    { label: "Просмотров", value: snap.summary.totalTabViews },
    { label: "Лайков", value: snap.summary.totalLikes },
    { label: "Скачиваний шаблонов", value: snap.summary.totalDownloads },
    { label: "Предложено идей", value: snap.summary.submissionsCount }
  ].map((card) => `<div class="${cardCls}"><span>${escapeHTML(card.label)}</span><strong${numCls}>${card.value}</strong></div>`).join("");

  const topRows = snap.topItems.slice(0, 10);
  tableWrap.innerHTML = topRows.length
    ? `<table class="stats-table"><thead><tr><th>Тип</th><th>Материал</th><th>Категория</th><th>Лайки</th></tr></thead><tbody>${topRows.map((row) => `<tr><td>${escapeHTML(row.type)}</td><td>${escapeHTML(row.title)}</td><td>${escapeHTML(row.category)}</td><td><strong>${row.count}</strong></td></tr>`).join("")}</tbody></table>`
    : '<p class="muted small">Пока нет реакций. Поставь лайки в разделе «Лайфхаки», чтобы увидеть рейтинг.</p>';
}

function bindReactions() {
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-like]");
    if (!button) return;
    const key = `${button.dataset.like}:${button.dataset.id}`;
    const likes = readStorage(STORAGE.likes, {});
    const nowLiked = !likes[key];
    likes[key] = nowLiked;
    writeStorage(STORAGE.likes, likes);

    const delta = nowLiked ? 1 : -1;
    const prevGlobal = key in globalLikes ? Number(globalLikes[key] || 0) : 0;
    globalLikes[key] = Math.max(0, prevGlobal + delta);
    if (REMOTE_STATS) {
      REMOTE_STATS.totalLikes = Math.max(0, Number(REMOTE_STATS.totalLikes || 0) + delta);
    }

    if (button.dataset.like === "lifehack") {
      renderHomeTopLifehacks();
      renderLifehacks();
    }
    renderStatsSection();

    trackEvent("reaction", { target: button.dataset.like, id: button.dataset.id, active: nowLiked });
    await syncGlobalLike(key, delta);

    if (button.dataset.like === "lifehack") {
      renderHomeTopLifehacks();
      renderLifehacks();
    }
    renderStatsSection();
  });
}

function renderCampusMaps() {
  $$("[data-campus-map]").forEach((container) => {
    let mode = "scheme";
    const render = () => {
      if (mode === "osm") {
        container.innerHTML = `
          <div class="campus-map-toolbar">
            <span>Онлайн-карта OpenStreetMap</span>
            <button class="mini-button" type="button" data-map-toggle>Показать схему корпусов</button>
          </div>
          <iframe src="https://www.openstreetmap.org/export/embed.html?bbox=56.1820%2C58.0058%2C56.1935%2C58.0106&amp;layer=mapnik&amp;marker=58.00865%2C56.18725" title="Онлайн-карта кампуса ПГНИУ" loading="lazy"></iframe>`;
      } else {
        container.innerHTML = `
          <div class="campus-map-toolbar">
            <span>Схема корпусов ПГНИУ</span>
            <div class="campus-map-tools">
              <a class="mini-button" href="assets/img/psu/campus-map.jpg?v=6" target="_blank" rel="noopener">Полный размер ↗</a>
              <button class="mini-button" type="button" data-map-toggle>Онлайн-карта (OSM)</button>
            </div>
          </div>
          <div class="campus-map-img-wrap">
            <a class="campus-map-link" href="assets/img/psu/campus-map.jpg?v=6" target="_blank" rel="noopener" title="Открыть карту в полном размере">
              <img class="campus-map-img" src="assets/img/psu/campus-map.jpg?v=6" alt="Карта корпусов кампуса ПГНИУ (ул. Букирева, Генкеля, Дзержинского, Данщина)" loading="lazy">
            </a>
          </div>
          <div class="map-info-bar">Красными стрелками показаны входы в корпуса и на территорию кампуса. Корпус № 2 (ИПФ) — ул. Генкеля, 7.</div>`;
      }
    };
    render();
    container.addEventListener("click", (event) => {
      if (event.target.closest("[data-map-toggle]")) {
        mode = mode === "scheme" ? "osm" : "scheme";
        render();
      }
    });
  });
}

function bindHeaderFooterActions() {
  $("#currentYear").textContent = String(new Date().getFullYear());
}

/* ------------------------------ Инициализация ------------------------------ */
async function initApp() {
  initTheme();
  bindNavigation();
  bindShare();
  bindReactions();
  bindDeletionActions();
  bindHeaderFooterActions();
  renderCampusMaps();
  bindBugForm();
  bindContributionForm();

  const hasCachedRemote = restoreRemoteCache();
  await loadAllData();

  populateTemplateSubjects();
  populateTeacherDepartments();
  populateGlossaryCategories();
  renderTeacherPicker();
  bindLifehacks();
  bindTemplates();
  bindTeachers();
  bindSpots();
  bindGlossary();
  renderRemoteSections(false);

  if (!hasCachedRemote && CONFIG.APPS_SCRIPT_URL) {
    $("#statsSummaryGrid")?.classList.add("is-syncing");
    $("#homeTopLifehacks")?.classList.add("is-syncing");
  }

  // Не блокируем первый экран: подгружаем общую базу фоном и плавно анимируем обновление
  loadGlobalLikes().then((synced) => {
    $("#statsSummaryGrid")?.classList.remove("is-syncing");
    $("#homeTopLifehacks")?.classList.remove("is-syncing");
    if (synced) renderRemoteSections(true);
    trackEvent("site_loaded", { dataFiles: Object.keys(DATA).length });
  });
}

document.addEventListener("DOMContentLoaded", initApp);
