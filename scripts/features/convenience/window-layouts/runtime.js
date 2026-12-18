import { MODULE_ID } from "../../../constants.js";
import { sleep } from "../../../utils/async.js";
import { canAccessSetting } from "../../../core/settings-utils.js";
import { externalGeometry, normalizeRecords, normalizeStore, number, recordKey, screenFor } from "./model.js";

const { ApplicationV2, DocumentSheetV2 } = foundry.applications.api;
export const t = (key, data) => data ? game.i18n.format(`LAZOPT.Features.windowLayouts.UI.${key}`, data)
    : game.i18n.localize(`LAZOPT.Features.windowLayouts.UI.${key}`);
export const ownerWindow = app => app.element?.ownerDocument?.defaultView;
export const isExternal = app => Boolean(ownerWindow(app) && ownerWindow(app) !== window && !ownerWindow(app).closed);
export const applications = () => [...foundry.applications.instances.values()].filter(app =>
    app instanceof ApplicationV2 && app.rendered && app.element?.isConnected);

const storeKey = () => `${MODULE_ID}.windowLayouts.${game.world.id}.${game.user.id}`;

export function loadStore() {
    const raw = localStorage.getItem(storeKey());
    // Повреждённое хранилище не перезаписываем пустой раскладкой.
    return normalizeStore(raw ? JSON.parse(raw) : {});
}

export function saveStore(store) {
    localStorage.setItem(storeKey(), JSON.stringify(store));
}

export function descriptor(app) {
    // У стороннего окна чтение document может завершиться ошибкой во время перерисовки.
    try { return describeWindow(app); }
    catch { return null; }
}

function describeWindow(app) {
    const document = app.document;
    if (document?.documentName === "JournalEntryPage") return null;
    if (document?.uuid && (app instanceof DocumentSheetV2 || document._sheet === app)) {
        return { kind: "document", uuid: document.uuid };
    }
    const Compendium = foundry.applications.sidebar.apps.Compendium;
    if (app instanceof Compendium && game.packs.has(app.collection?.collection)) {
        return { kind: "compendium", packId: app.collection.collection };
    }
    const tabName = app.tabName;
    if (app.isPopout && typeof tabName === "string" && ui[tabName]?.renderPopout) {
        return { kind: "sidebar", tabName };
    }
    const SettingsConfig = foundry.applications.settings?.SettingsConfig;
    if (typeof SettingsConfig === "function" && app instanceof SettingsConfig) {
        return { kind: "settings", category: app.tabGroups.categories ?? null };
    }
    // Сохраняем ключ регистрации, а не имя класса: меню можно безопасно создать тем же путём, что и ядро.
    const menus = [...(game.settings?.menus ?? [])].filter(([, menu]) => menu.type === app.constructor);
    if (menus.length === 1) return { kind: "settingsMenu", menuKey: menus[0][0] };
    return null;
}

export function externalWindows() {
    return [...new Set(applications().filter(isExternal).map(ownerWindow))];
}

export async function screenDetails(request = false, report = () => {}) {
    if (!window.isSecureContext || typeof window.getScreenDetails !== "function") return null;
    if (!request) {
        try {
            const status = await navigator.permissions.query({ name: "window-management" });
            if (status.state !== "granted") return null;
        } catch { return null; }
    }
    try { return await window.getScreenDetails(); }
    catch (error) {
        if (request) report(t("ScreensDenied"));
        console.warn("Laziriti Optimization | Window layouts", error);
        return null;
    }
}

export function collect({ external, internal, unloading = false }, details) {
    const records = [], skipped = [];
    const apps = applications().filter(app => app.id !== "lazopt-window-layouts"
        && app.options.window?.frame && app.options.window?.positioned);
    const groups = new Map();
    for (const app of apps) {
        // На выгрузке Foundry уже мог вызвать close(), но до удаления из реестра доступны
        // окно-владелец и его экранные координаты. app.position в этот момент — смещение внутри окна.
        const win = ownerWindow(app) ?? foundry.applications.detached?.windows.get(app.window?.windowId)?.window;
        if (!win || (win.closed && !unloading)) continue;
        const outside = win !== window;
        if (outside ? !external : !internal) continue;
        if (!outside && apps.some(parent => parent !== app && parent.element.contains(app.element))) continue;
        // Только главный владелец внешнего окна; страницы журнала живут вместе с ним.
        const key = outside ? win : app;
        if (!groups.has(key)) groups.set(key, { win, candidates: [] });
        groups.get(key).candidates.push(app);
    }
    for (const { win, candidates } of groups.values()) {
        try {
            const app = candidates.find(a => a.window?.windowId === a.id && descriptor(a))
                ?? candidates.find(a => descriptor(a));
            if (app) records.push(captureWindow(app, win, details));
            else skipped.push(candidates[0].id);
        } catch (error) {
            skipped.push({ id: candidates[0].id, error });
        }
    }
    return { records: normalizeRecords(records), skipped };
}

function captureWindow(app, win, details) {
    const outside = win !== window;
    const position = outside ? { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight }
        : app.position;
    const bounds = app.element.getBoundingClientRect();
    const geometry = Object.fromEntries(["left", "top", "width", "height"].map(k => [k,
        number(position[k], bounds[k] / (app.position.scale || 1))]));
    const screen = outside ? screenFor(Array.from(details?.screens ?? []), geometry) : null;
    return { ...descriptor(app), title: app.title, external: outside, ...geometry,
        display: screen ? {
            label: screen.label, left: screen.left, top: screen.top, width: screen.width, height: screen.height,
            relativeLeft: geometry.left - screen.left, relativeTop: geometry.top - screen.top
        } : null };
}

function existing(record) {
    return applications().find(app => recordKey(descriptor(app)) === recordKey(record));
}

async function open(record, signal) {
    let menu;
    if (record.kind === "settingsMenu") {
        menu = game.settings?.menus.get(record.menuKey);
        if (!menu || !canAccessSetting(record.menuKey, menu.restricted)) throw new Error(t("Unavailable"));
        if (!(menu.type?.prototype instanceof ApplicationV2)) throw new Error(t("Unsupported"));
    }
    const current = existing(record);
    let app = current;
    if (!app && record.kind === "document") {
        const document = await fromUuid(record.uuid);
        if (signal.aborted) return;
        if (!document || !document.visible) throw new Error(t("Unavailable"));
        app = document.sheet;
    } else if (!app && record.kind === "compendium") {
        const pack = game.packs.get(record.packId);
        if (!pack?.visible) throw new Error(t("Unavailable"));
        app = pack.apps.find(a => a instanceof ApplicationV2) ?? new pack.applicationClass({ collection: pack });
    } else if (!app && record.kind === "settings") {
        app = game.settings?.sheet;
    } else if (!app && record.kind === "settingsMenu") {
        app = new menu.type();
    } else if (!app) {
        const tab = ui[record.tabName];
        if (!tab?.renderPopout) throw new Error(t("Unavailable"));
        app = await tab.renderPopout();
    }
    if (signal.aborted) return;
    if (!(app instanceof ApplicationV2)) throw new Error(t("Unsupported"));
    // Явно начинаем внутри: у документа могло сохраниться старое detached-состояние.
    if (!current) await app.render({ force: true, window: { detached: false } });
    if (record.kind === "settings" && record.category) {
        // Модуль мог быть отключён после сохранения — отсутствующая категория не мешает открыть настройки.
        const tabs = app.element.querySelectorAll('.tabs [data-group="categories"][data-tab]');
        if ([...tabs].some(tab => tab.dataset.tab === record.category)) app.changeTab(record.category, "categories");
    }
    return app;
}

async function waitForPlacement(app, external, signal) {
    const started = Date.now();
    // render() завершается до отложенного #detach ядра: ждём реального переноса DOM в другое Window.
    while (!signal.aborted && Date.now() - started < 10500) {
        if (app.rendered && app.element?.isConnected && (external == null || isExternal(app) === external)) return;
        await sleep(30);
    }
    if (!signal.aborted) throw new Error(t("PlacementFailed"));
}

export async function restore(preset, details, signal, progress, onDetachFailed) {
    const errors = [];
    let restored = 0, inaccurate = 0;
    for (const record of preset.windows) {
        if (signal.aborted) break;
        let app;
        try {
            app = await open(record, signal);
            if (signal.aborted) break;
            if (app.minimized) await app.maximize();
            if (signal.aborted) break;
            if (record.external !== isExternal(app)) {
                if (record.external) {
                    // Ядро измеряет элемент перед открытием окна. Лист может ещё монтироваться после render().
                    await waitForPlacement(app, null, signal);
                    if (signal.aborted) break;
                    if (!isExternal(app)) await app.detachWindow();
                } else await app.attachWindow();
                await waitForPlacement(app, record.external, signal);
            }
            if (signal.aborted) break;
            if (record.external !== isExternal(app)) throw new Error(t("PlacementFailed"));
            if (record.external) {
                const win = ownerWindow(app);
                const expected = externalGeometry(record, Array.from(details?.screens ?? []));
                const matches = () => Math.abs(win.screenX - expected.left) <= 12
                    && Math.abs(win.screenY - expected.top) <= 12
                    && Math.abs(win.outerWidth - expected.width) <= 24
                    && Math.abs(win.outerHeight - expected.height) <= 24;
                for (const delay of [50, 100, 200, 300]) {
                    if (signal.aborted || win.closed) break;
                    win.moveTo(expected.left, expected.top);
                    win.resizeTo(expected.width, expected.height);
                    await sleep(delay);
                    if (matches()) break;
                }
                if (win.closed) throw new Error(t("PlacementFailed"));
                if (!matches()) inaccurate++;
            } else {
                // setPosition также применяет ограничения ядра и «пол» панели задач.
                app.setPosition({ left: record.left, top: record.top,
                    width: Math.min(record.width, window.innerWidth), height: Math.min(record.height, window.innerHeight) });
            }
            restored++;
        } catch (error) {
            if (record.external && app && !isExternal(app)) onDetachFailed?.(record, app);
            errors.push({ title: record.title, error: error?.message ?? String(error) });
        }
        progress?.(restored + errors.length, preset.windows.length);
    }
    if (errors.length) console.table(errors);
    return { restored, failed: errors.length, inaccurate };
}
