import { MODULE_ID } from "../constants.js";
import { escapeHTML } from "../utils/html.js";
import { registry } from "./registry.js";
import { applySettings, transferableKeys } from "./settings-io.js";
import { sameSettingValue } from "./settings-utils.js";
import { setupSettingsDialog } from "./settings-dialog.js";
import { setToolStatus } from "../utils/tool-status.js";

const label = key => game.i18n.localize(`LAZOPT.Tools.${key}`);
const storageKey = kind => `${MODULE_ID}.${kind}.${game.world.id}.${game.user.id}`;

export function readList(kind) {
    try {
        const list = JSON.parse(localStorage.getItem(storageKey(kind)));
        if (Array.isArray(list)) return list;
    } catch { /* Хранилище браузера может быть недоступно. */ }
    return [];
}

export function saveList(kind, list) {
    localStorage.setItem(storageKey(kind), JSON.stringify(list, (_key, value) =>
        value instanceof Set ? [...value] : value));
}

export function modified(id) {
    try {
        return ["enabled", ...registry.settingKeys(id)].some(key => {
            const name = `${id}.${key}`;
            const config = game.settings.settings.get(`${MODULE_ID}.${name}`);
            return config && !sameSettingValue(game.settings.get(MODULE_ID, name), config.default);
        });
    } catch { return false; }
}

export function personalSettings() {
    const settings = {};
    for (const key of transferableKeys()) {
        const config = game.settings.settings.get(`${MODULE_ID}.${key}`);
        if (!config || config.scope === "world") continue;
        const feature = registry.features.get(key.split(".")[0]);
        if (feature && !feature.constructor.isAvailable()) continue;
        settings[key] = game.settings.get(MODULE_ID, key);
    }
    return settings;
}

export async function profiles() {
    const list = readList("profiles");
    const options = list.map(({ name }, i) => `<option value="${i}">${escapeHTML(name)}</option>`).join("");
    const select = (_event, button) => Number(button.form.querySelector("select").value);
    const result = await foundry.applications.api.DialogV2.wait({
        window: { title: "LAZOPT.Tools.Profiles", icon: "fa-solid fa-user-gear" },
        position: { width: 510 }, modal: true,
        content: `<p class="lazopt-callout">${label("ProfileHint")}</p>
            <section class="lazopt-section">
                <h3 class="lazopt-heading"><i class="fa-solid fa-folder-open" inert></i>
                    <span>${label("Stored")}</span><small class="lazopt-badge">${list.length}</small></h3>
                ${options ? `<div class="lazopt-panel-body lazopt-profile-picker">
                    <select aria-label="${label("Stored")}">${options}</select></div>`
                    : `<div class="lazopt-empty"><i class="fa-solid fa-inbox" inert></i><span>${label("NoProfiles")}</span></div>`}
            </section>
            <section class="lazopt-section">
                <h3 class="lazopt-heading"><i class="fa-solid fa-floppy-disk" inert></i>${label("New")}</h3>
                <div class="lazopt-panel-body"><input aria-label="${label("New")}" type="text" maxlength="60" autocomplete="off"></div>
            </section>`,
        render: (_event, dialog) => {
            const form = setupSettingsDialog(dialog);
            const input = form.querySelector("input");
            const save = form.querySelector('[data-action="save"]');
            const load = form.querySelector('[data-action="load"]');
            if (load) {
                form.querySelector(".lazopt-profile-picker").append(form.querySelector('[data-action="delete"]'));
                save.before(load);
            }
            const update = () => {
                const name = input.value.trim();
                const replace = name && list.some(entry => entry.name === name);
                save.disabled = !name;
                save.classList.toggle("lazopt-primary-action", !!name || !load);
                load?.classList.toggle("lazopt-primary-action", !name);
                setToolStatus(form, label(replace ? "WillReplace" : name ? "WillSave" : load ? "PickProfile" : "New"),
                    { state: replace ? "warning" : name ? "idle" : "empty" });
            };
            input.addEventListener("input", update);
            update();
            if (!load) input.focus();
        },
        buttons: [
            { action: "save", icon: "fa-solid fa-floppy-disk", label: "LAZOPT.Menu.Save", callback: (_event, button) =>
                ({ name: button.form.querySelector("input").value.trim() }) },
            ...(options ? [
                { action: "load", type: "button", default: true, icon: "fa-solid fa-folder-open", label: "LAZOPT.Tools.Load", callback: (...args) => ({ load: select(...args) }) },
                { action: "delete", type: "button", icon: "fa-solid fa-trash", label: "LAZOPT.Tools.RemoveProfile", callback: (...args) => ({ remove: select(...args) }) }
            ] : [])
        ]
    });
    if (!result) return;
    if (list[result.load]) return applySettings(list[result.load], { profile: true });
    if (list[result.remove]) {
        if (!await confirmAction("Delete", list[result.remove].name)) return;
        list.splice(result.remove, 1);
    } else {
        const name = result.name;
        if (!name) return ui.notifications.warn(label("New"));
        const index = list.findIndex(entry => entry.name === name);
        if (index >= 0 && !await confirmAction("Replace", name)) return;
        list[index < 0 ? list.length : index] = { name, worldId: game.world.id, settings: personalSettings() };
    }
    saveList("profiles", list);
    ui.notifications.info(label("Saved"));
}

function confirmAction(key, text) {
    return foundry.applications.api.DialogV2.confirm({
        window: { title: `LAZOPT.Tools.${key}` }, content: `<p>${escapeHTML(text)}</p>`
    });
}

function reportSnapshot() {
    const rows = [...registry.features.values()].map(({ id, active }) => {
        const { state, ms, error } = registry.diagnostics.get(id) ?? {};
        return { id, active, state: label(state ?? "off"), timing: ms != null ? `${ms.toFixed(2)} ms` : "", error };
    });
    const errors = rows.filter(row => row.error).length;
    return {
        versions: `Foundry ${game.version} · ${game.system.id} ${game.system.version} · Laziriti ${game.modules.get(MODULE_ID)?.version}`,
        summary: `${label("active")} ${rows.filter(f => f.active).length}/${rows.length} · ${label("error")} ${errors}`,
        rows, errors,
        history: registry.history.map(({ time, key }) => `${new Date(time).toLocaleTimeString()} · ${key}`)
    };
}

function reportText({ versions, summary, rows, history }) {
    return [
        versions, summary, label("Timing"),
        ...rows.map(({ id, state, timing, error }) => [id, state, timing, error].filter(Boolean).join(" · ")),
        "", label("History"), ...history
    ].join("\n");
}

export function report() {
    return reportText(reportSnapshot());
}

function reportSection(key, icon, lines, open = false) {
    const heading = `<i class="fa-solid fa-${icon}" aria-hidden="true"></i>
        <span>${escapeHTML(label(key))}</span><small class="lazopt-badge">${lines.length}</small>`;
    const tone = key === "History" ? "automation" : "sky";
    if (!lines.length) return `<section class="lazopt-section" data-tone="${tone}"><h3 class="lazopt-heading">${heading}</h3></section>`;
    return `<details class="lazopt-section" data-tone="${tone}" ${open ? "open" : ""}>
        <summary class="lazopt-heading">${heading}
            <i class="fa-solid fa-chevron-right" aria-hidden="true"></i></summary>
        <div class="lazopt-panel-body">${lines.join("")}</div></details>`;
}

export async function showReport() {
    const snapshot = reportSnapshot();
    const { versions, summary, rows, errors, history } = snapshot;
    // Ошибки показываем первыми только в окне. В буфере сохраняем порядок реестра.
    const lines = rows.toSorted((a, b) => Number(!!b.error) - Number(!!a.error)).map(({ id, state, timing, error }) =>
        `<div class="lazopt-report-row"><strong>${escapeHTML(id)}</strong>
            <span>${escapeHTML([state, timing].filter(Boolean).join(" · "))}</span>
            ${error ? `<code>${escapeHTML(error)}</code>` : ""}</div>`);
    const action = await foundry.applications.api.DialogV2.wait({
        window: { title: "LAZOPT.Tools.Report" }, position: { width: 660 },
        content: `<div class="lazopt-callout">${escapeHTML(versions)}</div>
            ${reportSection("History", "clock-rotate-left", history.map(line => `<div>${escapeHTML(line)}</div>`))}
            ${reportSection("Timing", "stopwatch", lines, true)}`,
        render: (_event, dialog) => {
            const form = setupSettingsDialog(dialog);
            form.dataset.density = "compact";
            form.classList.add("lazopt-report");
            form.querySelector('[data-action="copy"]').classList.add("lazopt-primary-action");
            setToolStatus(form, summary, { state: errors ? "error" : "idle" });
        },
        buttons: [
            { action: "close", type: "button", label: "APPLICATION.ACTIONS.Close" },
            { action: "copy", icon: "fa-solid fa-copy", label: "LAZOPT.Tools.Copy", default: true }
        ]
    });
    if (action === "copy") await game.clipboard.copyPlainText(reportText(snapshot));
}
