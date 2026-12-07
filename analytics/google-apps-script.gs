/**
 * Google Apps Script для сбора статистики лайков, событий, предложенных материалов и баг-репортов
 * сайта «Навигатор первокурсника ИПФ ПГНИУ».
 *
 * Инструкция по подключению — в файле ANALYTICS_GUIDE.md.
 */

const SHEETS = {
  LIKES: "Likes",
  EVENTS: "Events",
  SUBMISSIONS: "Submissions",
  BUGS: "BugReports",
  SUMMARY: "Summary"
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

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  setupSpreadsheet();
  const action = (e && e.parameter && e.parameter.action) || "likes";
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  if (action === "likes") {
    const sheet = ss.getSheetByName(SHEETS.LIKES);
    const values = sheet.getDataRange().getValues();
    const likes = {};
    for (let i = 1; i < values.length; i++) {
      const key = String(values[i][0] || "").trim();
      if (key) likes[key] = Math.max(0, Number(values[i][1] || 0));
    }
    return jsonResponse({ ok: true, likes });
  }

  return jsonResponse({ ok: true, message: "IPF Analytics endpoint active" });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    setupSpreadsheet();
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    const data = JSON.parse(raw);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const now = new Date().toISOString();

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
      return jsonResponse({ ok: true });
    }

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
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: "Unknown payload" });
  } finally {
    lock.releaseLock();
  }
}
