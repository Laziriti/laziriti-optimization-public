import { MODULE_ID } from "../../../constants.js";

export const HISTORY_BYTES = 32 * 1024 ** 2;
export const HISTORY_COUNT = 5;

// Порядок от новых к старым. Последний отчёт сохраняем целиком даже при превышении бюджета.
export function retainedCount(entries, budget = HISTORY_BYTES) {
    let count = 0;
    for (const entry of entries) {
        if (count === HISTORY_COUNT || (count && entry.bytes > budget)) break;
        budget -= entry.bytes;
        count++;
    }
    return count;
}

function summary(report, bytes) {
    const { time, targetName, settingsKey, checks, settings } = report;
    return { time, targetName, settingsKey, checks, settings, count: report.issues.length, bytes };
}

// Делим сериализацию на части, чтобы не создавать одну большую строку со всеми находками.
function snapshot(report) {
    const { issues, ...header } = report;
    const parts = [JSON.stringify(header).slice(0, -1), ',"issues":['];
    for (let i = 0; i < issues.length; i += 512) {
        if (i) parts.push(",");
        parts.push(new Blob([JSON.stringify(issues.slice(i, i + 512)).slice(1, -1)]));
    }
    return new Blob([...parts, "]}"], { type: "application/json" });
}

function openHistory() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(MODULE_ID + ".worldAudit", 2);
        request.onupgradeneeded = ({ oldVersion }) => {
            const db = request.result;
            const summaries = db.createObjectStore("summaries");
            if (!oldVersion) {
                db.createObjectStore("reports");
                return;
            }
            // Однократно строим сводки версии 1 по одному снимку. Сами снимки не меняем.
            const cursor = request.transaction.objectStore("reports").openCursor();
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                const report = row.value;
                summaries.put(summary(report, snapshot(report).size), row.key);
                row.continue();
            };
        };
        request.onsuccess = () => {
            request.result.onversionchange = () => request.result.close();
            resolve(request.result);
        };
        request.onerror = () => reject(request.error);
    });
}

export async function auditHistory(action, report) {
    const owner = JSON.stringify([document.baseURI.split("?")[0], game.world.id, game.user.id]);
    const range = IDBKeyRange.bound([owner, 0], [owner, Number.MAX_SAFE_INTEGER]);
    const payload = action === "save" ? snapshot(report) : null;
    const db = await openHistory();
    try {
        const result = await new Promise((resolve, reject) => {
            const reading = action === "read" || action === "load";
            const tx = db.transaction(["reports", "summaries"], reading ? "readonly" : "readwrite");
            const reports = tx.objectStore("reports");
            const summaries = tx.objectStore("summaries");
            tx.onabort = () => reject(tx.error);
            if (action === "load") {
                const request = reports.get([owner, report.time]);
                tx.oncomplete = () => resolve(request.result);
                return;
            }

            // Обе записи меняются в одной транзакции. При нехватке места удаление тоже откатится.
            const remove = key => {
                summaries.delete(key);
                reports.delete(key);
            };
            if (action === "clear") remove(range);
            if (action === "remove") remove([owner, report.time]);
            if (payload) {
                const key = [owner, report.time];
                reports.put(payload, key);
                summaries.put(summary(report, payload.size), key);
            }
            let entries;
            const list = summaries.getAll(range);
            list.onsuccess = () => {
                entries = list.result.reverse();
                if (payload) {
                    for (const entry of entries.splice(retainedCount(entries))) remove([owner, entry.time]);
                }
            };
            tx.oncomplete = () => resolve(entries);
        });
        if (result instanceof Blob) return JSON.parse(await result.text());
        return result;
    } finally {
        db.close();
    }
}

export function asCsv(rows) {
    const columns = ["group", "rootName", "kind", "label", "uuid", "slot", "reference", "target",
        "count", "size", "width", "height", "limit", "status", "unchecked", "advice"];
    const cell = value => {
        let text = String(value ?? "");
        // Защита от выполнения формул при открытии выгрузки в таблицах.
        if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
        return '"' + text.replaceAll('"', '""') + '"';
    };
    return "\uFEFF" + [columns.join(","), ...rows.map(row => columns.map(key => cell(row[key])).join(","))].join("\r\n");
}
