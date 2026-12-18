import { sleep } from "../../../utils/async.js";
import { ensureDataDirectory } from "../../../utils/files.js";
import { log } from "../../../core/logger.js";

export { sleep } from "../../../utils/async.js";
export { escapeHTML as esc } from "../../../utils/html.js";

export const ARCHIVE_FORMAT = "foundry-scene-json-archive";
export const ARCHIVE_VERSION = 2;

/** Сколько файлов одновременно уходит на загрузку при экспорте. */
export const UPLOAD_PIPELINE_DEPTH = 2;
/** Пауза между пачками сцен, чтобы сборщик мусора успевал освобождать документы. */
export const GC_PAUSE_EVERY = 80;
export const GC_PAUSE_MS = 20;
export const RETRY_COUNT = 2;
export const RETRY_DELAY = 300;
export const INDIVIDUAL_CONCURRENCY = 10;

/** Текущие параметры фичи (обновляются в onEnable). */
export const settings = { archiveRoot: "scene-json-archives" };

/* ---------------------------------------------------- */
/*  Предпочтения окна (на клиенте)                      */
/* ---------------------------------------------------- */

const PREFS_KEY = "lazopt-scene-archive-prefs";

function loadPrefs() {
    try {
        return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {};
    } catch {
        return {};
    }
}

export const prefs = {
    get: (key, fallback) => loadPrefs()[key] ?? fallback,
    set(key, value) {
        try {
            localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), [key]: value }));
        } catch { /* хранилище недоступно — настройки просто не запомнятся */ }
    }
};

/* ---------------------------------------------------- */
/*  Форматирование                                      */
/* ---------------------------------------------------- */

export const slugify = value => String(value ?? "x").toLowerCase().trim()
    .replace(/[^a-z0-9а-яё_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "x";

export function basename(path) {
    const last = String(path ?? "").split("?")[0].replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

export const exportText = (key, data = {}) => game.i18n.format("LAZOPT.Features.sceneArchive.Export." + key, data);

export function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} ${exportText("Bytes")}`;
    if (value < 1048576) return `${(value / 1024).toFixed(1)} ${exportText("KB")}`;
    return `${(value / 1048576).toFixed(1)} ${exportText("MB")}`;
}

export function formatDate(value) {
    try {
        return new Intl.DateTimeFormat(game.i18n.lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
    } catch {
        return String(value ?? "");
    }
}

export function formatDuration(ms) {
    const seconds = Math.round(ms / 1000);
    return exportText(seconds < 60 ? "Seconds" : "Minutes", { m: Math.floor(seconds / 60), s: seconds % 60 });
}

export const isVideo = path => /\.(webm|mp4|m4v|ogv|ogg)$/i.test(String(path ?? "").split("?")[0]);

export const timestampId = () => new Date().toISOString()
    .replace(/\.\d{3}z$/i, "").replace(/:/g, "-").replace("T", "_");

export const toArray = collection => {
    if (!collection) return [];
    if (Array.isArray(collection)) return collection;
    if (typeof collection.values === "function") return [...collection.values()];
    return [...collection];
};

export function debounce(fn, ms) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
}

/* ---------------------------------------------------- */
/*  Компендиумы                                         */
/* ---------------------------------------------------- */

export const packType = pack => pack.documentName ?? pack.metadata?.type ?? "";
export const packPackage = pack =>
    pack.metadata?.packageName ?? pack.metadata?.package ?? pack.metadata?.packageId ?? "";

/** Путь папки документа внутри компендиума: «Родитель / Дочерняя». */
export function documentFolderPath(doc, pack) {
    let folder = doc.folder;
    if (!folder) return null;
    if (typeof folder === "string") folder = pack.folders?.get(folder) ?? null;
    if (!folder?.name) return null;

    const parts = [];
    const seen = new Set();

    for (let current = folder; current?.name && !seen.has(current.id ?? current._id);) {
        seen.add(current.id ?? current._id);
        parts.unshift(current.name);

        let parent = current.folder;
        if (typeof parent === "string") parent = pack.folders?.get(parent) ?? null;
        if (!parent || parent === current) break;
        current = parent;
    }

    return parts.join(" / ") || null;
}

/** Создать (или найти) цепочку папок сцен в мире. @returns {Promise<string|null>} id последней папки */
export async function ensureWorldFolder(path) {
    const FolderDoc = CONFIG.Folder.documentClass;
    let parentId = null;

    for (const name of path.split(" / ").filter(Boolean)) {
        const existing = game.folders.find(folder =>
            folder.name === name && folder.type === "Scene" && (folder.folder?.id ?? null) === parentId
        );
        parentId = existing
            ? existing.id
            : (await FolderDoc.create({ name, type: "Scene", folder: parentId })).id;
    }

    return parentId;
}

export function clearPack(pack) {
    try {
        if (typeof pack.clear === "function" && pack.size > 0) pack.clear();
    } catch { /* кэш не обязателен */ }
}

/* ---------------------------------------------------- */
/*  Файлы Data                                          */
/* ---------------------------------------------------- */

const filePicker = () => foundry.applications.apps.FilePicker.implementation;

export const browseDir = path => filePicker().browse("data", path);

export const ensureDir = path => ensureDataDirectory(filePicker(), path);

export async function uploadJSON(dir, name, data) {
    const text = JSON.stringify(data);
    const file = new File([text], name, { type: "application/json" });
    const result = await filePicker().upload("data", dir, file, {}, { notify: false });

    if (result?.error || !result?.path) {
        throw new Error([exportText("WriteFailed", { file: name }), result?.error].filter(Boolean).join(" "));
    }
    return { result, bytes: new TextEncoder().encode(text).byteLength };
}

export async function fetchJSON(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

export const findFile = (files, name) => (files ?? []).find(path => basename(path) === name);

/** Очередь загрузки: не более `max` файлов одновременно. */
export class UploadPipe {
    bytes = 0;
    errors = [];

    #max;
    #active = 0;

    constructor(max = UPLOAD_PIPELINE_DEPTH) {
        this.#max = max;
    }

    async submit(dir, name, data) {
        while (this.#active >= this.#max) await sleep(30);
        this.#active++;

        uploadJSON(dir, name, data)
            .then(result => { this.bytes += result.bytes; })
            .catch(error => { this.errors.push(error); })
            .finally(() => { this.#active--; });
    }

    async flush() {
        while (this.#active > 0) await sleep(50);
    }
}

export async function loadOne(pack, entry, progress) {
    let last = null;

    for (let attempt = 0; attempt <= RETRY_COUNT; attempt++) {
        try {
            if (progress.cancelled) break;
            if (attempt) await Promise.race([sleep(RETRY_DELAY * attempt), progress.stopped]);
            if (progress.cancelled) break;
            const document = await pack.getDocument(entry._id);
            if (!document) throw new Error(exportText("MissingScene"));
            return { entry, document, error: null };
        } catch (error) {
            last = error;
        }
    }

    return { entry, document: null, error: last };
}

/** Выполнить действие, показав ошибку пользователю вместо необработанного исключения. */
export async function safeRun(fn) {
    try {
        return await fn();
    } catch (error) {
        log.error("Scene archive:", error);
        ui.notifications.error(`${exportText("Archive")} · ${error?.message ?? error}`);
    }
}
