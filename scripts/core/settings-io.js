import { canEditFeatureSetting, sameSettingValue } from "./settings-utils.js";
import { MODULE_ID } from "../constants.js";
import { escapeHTML } from "../utils/html.js";
import { log } from "./logger.js";
import { registry } from "./registry.js";
import { setupSettingsDialog } from "./settings-dialog.js";
import { setToolStatus } from "../utils/tool-status.js";

const I18N = "LAZOPT.IO";

/** Метка файла настроек: по ней отличаем свой файл от любого другого JSON. */
const FORMAT = "laziriti-optimization-settings";
const VERSION = 1;

/** Ключи (без префикса модуля) всех настроек, которые переносятся между браузерами. */
export function transferableKeys() {
    const keys = new Set(["debug"]);

    for (const [featureId, { constructor: FeatureClass }] of registry.features) {
        if (FeatureClass.shared && !FeatureClass.isAvailable()) continue;
        keys.add(`${featureId}.enabled`);
        for (const key of registry.settingKeys(featureId)) keys.add(`${featureId}.${key}`);
    }

    return keys;
}

/* ---------------------------------------------------- */
/*  Экспорт                                             */
/* ---------------------------------------------------- */

/** Сохранить настройки модуля этого браузера в JSON-файл. */
export async function exportSettings() {
    const settings = {};
    for (const key of transferableKeys()) {
        if (!game.settings.settings.has(`${MODULE_ID}.${key}`)) continue;
        settings[key] = game.settings.get(MODULE_ID, key);
    }

    const data = {
        format: FORMAT,
        version: VERSION,
        moduleVersion: game.modules.get(MODULE_ID)?.version ?? null,
        foundryVersion: game.version,
        worldId: game.world.id,
        exportedAt: new Date().toISOString(),
        settings
    };

    // Set (списки вкладок, форматов) в JSON не превращается сам.
    const text = JSON.stringify(data, (_key, value) => value instanceof Set ? [...value] : value, 2);
    const filename = `${MODULE_ID}-settings-${new Date().toISOString().slice(0, 10)}.json`;

    const savedAs = await saveFile(text, filename);
    if (savedAs) ui.notifications.info(game.i18n.format(`${I18N}.Exported`, { name: savedAs }));
}

/**
 * Сохранить текст в файл. Где есть диалог «Сохранить как» (Chromium на https/localhost) — используем его:
 * это настоящее сохранение, а не ссылка, которую некоторые браузеры открывают во вкладке.
 *
 * @returns {Promise<string|null>} имя сохранённого файла; null — пользователь отменил диалог
 */
async function saveFile(text, filename) {
    if (typeof window.showSaveFilePicker === "function") {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [{ description: "JSON", accept: { "application/json": [".json"] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(text);
            await writable.close();
            return handle.name;
        } catch (error) {
            if (error?.name === "AbortError") return null;
            log.warn("Settings export: save dialog failed, falling back to link download", error);
        }
    }

    // octet-stream, а не application/json: браузер не предлагает «открыть» такой файл.
    const url = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.target = "_self";

    document.body.append(link);
    link.click();
    link.remove();

    // Скачивание начинается сразу; адрес освобождаем с запасом.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return filename;
}

/* ---------------------------------------------------- */
/*  Импорт                                              */
/* ---------------------------------------------------- */

/**
 * Выбрать JSON-файл и применить из него настройки модуля.
 * Неизвестные ключи (например, фичи другой системы) пропускаются, значения проверяет сам Foundry.
 *
 * @returns {Promise<{applied: number, unchanged: number, skipped: number, failed: number}|null>}
 *          null — файл не выбран или не подошёл
 */
export async function importSettings() {
    // Диалог выбора файла открывается только из обработчика клика — до первого await.
    const file = await pickFile();
    if (!file) return null;

    const data = await readSettingsFile(file);
    if (!data) {
        ui.notifications.error(game.i18n.localize(`${I18N}.BadFile`));
        return null;
    }
    // У старых файлов без поля version была та же структура, что у формата 1.
    const version = Object.hasOwn(data, "version") ? data.version : 1;
    if (version !== VERSION) {
        ui.notifications.error(game.i18n.localize(`${I18N}.UnsupportedVersion`));
        return null;
    }

    return applySettings(data);
}

function displayValue(value) {
    if (typeof value === "boolean") return game.i18n.localize(value ? "LAZOPT.Tools.Yes" : "LAZOPT.Tools.No");
    if (value instanceof Set) value = [...value];
    return typeof value === "string" ? value : JSON.stringify(value);
}

async function reviewChanges(changes, worldId, profile) {
    const world = changes.filter(change => change.config.scope === "world").length;
    const personal = changes.length - world;
    const foreign = !worldId || worldId !== game.world?.id;
    const warning = foreign && changes.some(c => c.config.scope !== "client")
        ? `<p class="lazopt-callout lazopt-foreign">${escapeHTML(game.i18n.localize("LAZOPT.Tools.Foreign"))}</p>` : "";
    const text = key => escapeHTML(game.i18n.localize(`${I18N}.${key}`));
    const field = (key, value) => `<span class="lazopt-review-value"><small>${text(key)}</small><span>${escapeHTML(displayValue(value)) || text("EmptyValue")}</span></span>`;
    const rows = changes.map(({ key, value, current, config }, index) => {
        const feature = registry.features.get(key.split(".")[0]);
        const title = feature ? game.i18n.localize(`${feature.constructor.i18nKey}.Name`) : "";
        const label = game.i18n.localize(config.name ?? key);
        const scope = game.i18n.localize(`LAZOPT.Tools.${config.scope}`);
        const checked = !foreign || config.scope === "client";
        return `<label class="lazopt-choice" data-scope="${config.scope}">
            <input type="checkbox" data-index="${index}" ${checked ? "checked" : ""}>
            <span><strong>${escapeHTML([title, label].filter(Boolean).join(" · "))}</strong>
            <small class="lazopt-badge">${escapeHTML(scope)}</small>
            ${field("Before", current)}${field("After", value)}</span></label>`;
    });
    const apply = (action, label) => ({
        action, label,
        callback: (_event, button) => ({
            action, selected: new Set(Array.from(button.form.querySelectorAll("[data-index]:checked"),
                input => Number(input.dataset.index)))
        })
    });
    const choice = await foundry.applications.api.DialogV2.wait({
        window: { title: profile ? "LAZOPT.Tools.Profiles" : "LAZOPT.Menu.Import" },
        position: { width: 650 }, modal: true,
        content: `${warning}<section class="lazopt-section">
            <h3 class="lazopt-heading"><i class="fa-solid fa-list-check" inert></i>
                <span>${text("Changes")}</span><small class="lazopt-badge">${changes.length}</small></h3>
            <div class="lazopt-panel-body lazopt-review">
                <p class="lazopt-callout">${escapeHTML(game.i18n.format(`${I18N}.Review`, { personal, world }))}</p>
                ${rows.join("")}
            </div></section>`,
        render: (_event, dialog) => {
            const form = setupSettingsDialog(dialog);
            form.dataset.density = "compact";
            const applyAll = form.querySelector('[data-action="world"]');
            const mine = form.querySelector('[data-action="personal"]');
            applyAll.classList.add("lazopt-primary-action");
            const update = () => {
                const selected = form.querySelectorAll("[data-index]:checked");
                const world = form.querySelectorAll('[data-scope="world"] [data-index]:checked').length;
                const personal = selected.length - world;
                applyAll.disabled = !selected.length;
                if (mine) mine.disabled = !personal;
                setToolStatus(form, selected.length ? game.i18n.format(`${I18N}.Selected`, { personal, world })
                    : game.i18n.localize(`${I18N}.SelectChanges`),
                    { state: world ? "warning" : personal ? "idle" : "empty" });
            };
            form.addEventListener("change", update);
            update();
        },
        buttons: [
            { action: "cancel", label: "COMMON.Cancel", default: true },
            ...(personal && world ? [apply("personal", `${I18N}.PersonalOnly`)] : []),
            apply("world", "LAZOPT.Tools.Apply")
        ]
    });
    return choice?.selected ? choice : null;
}

export async function applySettings(data, { profile = false } = {}) {
    const allowed = transferableKeys();
    const result = { applied: 0, unchanged: 0, skipped: 0, failed: 0 };

    const changes = [];
    for (const [key, value] of Object.entries(data.settings)) {
        const config = game.settings.settings.get(`${MODULE_ID}.${key}`);
        if (!allowed.has(key) || !canEditFeatureSetting(config) || (profile && config.scope === "world")) {
            result.skipped++;
            continue;
        }

        try {
            const current = game.settings.get(MODULE_ID, key);
            if (sameSettingValue(current, value)) {
                result.unchanged++;
                continue;
            }

            changes.push({ key, value, config, current });
        } catch (error) {
            result.failed++;
            log.warn(`Settings import: "${key}" unavailable`, error);
        }
    }

    const choice = changes.length ? await reviewChanges(changes, data.worldId, profile) : null;
    if (changes.length && !choice) return null;
    for (const [index, { key, value, config, current }] of changes.entries()) {
        if (!choice.selected.has(index) || !canEditFeatureSetting(config)
            || (config.scope === "world" && choice.action !== "world")) {
            result.skipped++;
            continue;
        }
        try {
            // За время просмотра другой клиент мог изменить значение.
            if (!sameSettingValue(game.settings.get(MODULE_ID, key), current)) {
                result.skipped++;
                continue;
            }
            await game.settings.set(MODULE_ID, key, value);
            result.applied++;
        } catch (error) {
            result.failed++;
            log.warn(`Settings import: "${key}" rejected`, error);
        }
    }

    const message = game.i18n.format(`${I18N}.Imported`, result);
    if (result.failed) ui.notifications.warn(message);
    else ui.notifications.info(message);

    return result;
}

function pickFile() {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
        // Отмену диалога браузер сообщает событием cancel.
        input.addEventListener("cancel", () => resolve(null), { once: true });
        input.click();
    });
}

async function readSettingsFile(file) {
    try {
        const data = JSON.parse(await file.text());
        const valid = (data?.format === FORMAT)
            && data.settings
            && (typeof data.settings === "object")
            && !Array.isArray(data.settings);

        return valid ? data : null;
    } catch (error) {
        log.warn("Settings import: cannot read file", error);
        return null;
    }
}
