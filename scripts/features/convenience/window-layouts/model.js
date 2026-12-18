/** Чистые преобразования раскладок; координаты 0 и отрицательные значения допустимы. */
export const number = (value, fallback) => value !== null && value !== "" && Number.isFinite(Number(value))
    ? Math.round(Number(value)) : fallback;

export function recordKey(record) {
    switch (record?.kind) {
        case "document": return record.uuid ? `document:${record.uuid}` : null;
        case "compendium": return record.packId ? `compendium:${record.packId}` : null;
        case "sidebar": return record.tabName ? `sidebar:${record.tabName}` : null;
        case "settings": return "settings";
        case "settingsMenu": return record.menuKey ? `settingsMenu:${record.menuKey}` : null;
        default: return null;
    }
}

export function normalizeRecords(records) {
    const result = new Map();
    for (const raw of Array.isArray(records) ? records : []) {
        if (!raw || typeof raw !== "object") continue;
        const record = {
            kind: raw.kind ?? (raw.uuid ? "document" : raw.packId ? "compendium" : "sidebar"),
            uuid: typeof raw.uuid === "string" ? raw.uuid.split(".JournalEntryPage.")[0] : null,
            packId: typeof raw.packId === "string" ? raw.packId : null,
            tabName: typeof raw.tabName === "string" ? raw.tabName : null,
            menuKey: typeof raw.menuKey === "string" ? raw.menuKey : null,
            category: typeof raw.category === "string" ? raw.category : null,
            title: String(raw.title ?? ""),
            external: raw.external !== false,
            left: number(raw.left, 100), top: number(raw.top, 100),
            width: Math.max(100, number(raw.width, 800)),
            height: Math.max(100, number(raw.height, 600)),
            display: raw.display && typeof raw.display === "object" ? { ...raw.display } : null
        };
        const key = recordKey(record);
        if (!key) continue;
        // Основная запись журнала предпочтительнее старой записи его страницы.
        if (!result.has(key) || !(typeof raw.uuid === "string" && raw.uuid.includes(".JournalEntryPage."))) result.set(key, record);
    }
    return [...result.values()];
}

export function normalizeStore(raw = {}) {
    const presets = (Array.isArray(raw?.presets) ? raw.presets : []).filter(p => p && typeof p.id === "string").map(p => ({
        id: p.id, name: String(p.name ?? ""), savedAt: p.savedAt ?? null,
        external: p.external !== false, internal: p.internal === true, restoreOnStartup: p.restoreOnStartup === true,
        windows: normalizeRecords(p.windows)
    }));
    return { version: 1, activePresetId: raw?.activePresetId ?? presets[0]?.id ?? null, presets };
}

export function startupWindows(store) {
    const windows = new Map();
    for (const preset of store.presets) {
        if (!preset.restoreOnStartup) continue;
        for (const record of preset.windows) {
            const key = recordKey(record);
            // Последний отмеченный пресет задаёт положение окна и его место в порядке открытия.
            windows.delete(key);
            windows.set(key, record);
        }
    }
    return [...windows.values()];
}

/** Строгое совпадение отдельно от запасного выбора: UI не выдаёт замену монитора за совпадение. */
export function matchScreen(screens, saved) {
    if (!saved) return null;
    return screens.find(s => saved.label && s.label === saved.label)
        ?? screens.find(s => ["left", "top", "width", "height"].every(k => s[k] === saved[k])) ?? null;
}

export function screenFor(screens, geometry) {
    const x = geometry.left + geometry.width / 2;
    const y = geometry.top + geometry.height / 2;
    return screens.toSorted((a, b) => {
        const distance = s => Math.max(s.left - x, 0, x - s.left - s.width) ** 2
            + Math.max(s.top - y, 0, y - s.top - s.height) ** 2;
        return distance(a) - distance(b);
    })[0] ?? null;
}

export function externalGeometry(record, screens) {
    const target = matchScreen(screens, record.display) ?? screenFor(screens, record);
    let left = record.left, top = record.top;
    if (target && record.display) {
        left = target.left + number(record.display.relativeLeft, 0);
        top = target.top + number(record.display.relativeTop, 0);
    }
    const width = Math.min(record.width, target?.availWidth ?? record.width);
    const height = Math.min(record.height, target?.availHeight ?? record.height);
    if (target) {
        const x = target.availLeft ?? target.left, y = target.availTop ?? target.top;
        left = Math.max(x, Math.min(left, x + (target.availWidth ?? target.width) - width));
        top = Math.max(y, Math.min(top, y + (target.availHeight ?? target.height) - height));
    }
    return { left, top, width, height };
}
