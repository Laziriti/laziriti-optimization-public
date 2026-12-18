import { setToolStatus } from "../../../utils/tool-status.js";
import { escapeHTML as esc } from "../../../utils/html.js";
import { interfaceScale } from "../../../utils/applications.js";
import { MODULE_ID } from "../../../constants.js";
import { matchScreen } from "./model.js";
import { collect, externalWindows, loadStore, restore, saveStore, screenDetails, t } from "./runtime.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

export class WindowLayoutsApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-window-layouts", classes: ["lazopt-wl"],
        window: { title: "LAZOPT.Features.windowLayouts.Name", icon: "fa-solid fa-window-restore", resizable: true },
        position: { width: 940, height: 720 },
        actions: Object.fromEntries(["selectPreset", "save", "overwrite", "rename", "delete", "restore", "screens", "raise", "closeExternal", "forgetSession"]
            .map(key => [key, WindowLayoutsApp.#onAction]))
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/window-layouts.hbs` } };

    #store;
    #details = null;
    #busy = false;
    #status = "";
    #feedback = {};
    #abort = new AbortController();
    #isStartupRestoring;
    #sessionMode;
    #forgetSession;
    #external = true;
    #internal = false;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        const scale = interfaceScale();
        config.position.width = Math.min(config.position.width * scale, window.innerWidth - 32);
        config.position.height = Math.min(config.position.height * scale, window.innerHeight - 32);
        return config;
    }

    constructor(isStartupRestoring = () => false, sessionMode = false, forgetSession = null) {
        super();
        this.#isStartupRestoring = isStartupRestoring;
        this.#sessionMode = sessionMode;
        this.#forgetSession = forgetSession;
        this.#store = loadStore();
        this.#select(this.#store.activePresetId);
        void screenDetails().then(details => {
            if (this.#abort.signal.aborted) return;
            this.#details = details;
            if (this.rendered) this.render();
        });
    }

    get #preset() { return this.#store.presets.find(p => p.id === this.#store.activePresetId); }

    #select(id) {
        this.#store.activePresetId = this.#store.presets.some(p => p.id === id) ? id : this.#store.presets[0]?.id ?? null;
        const preset = this.#preset;
        this.#external = preset?.external ?? true;
        this.#internal = preset?.internal ?? false;
    }

    #persist() { saveStore(this.#store); }

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const screens = Array.from(this.#details?.screens ?? []);
        const preset = this.#preset;
        const windows = (preset?.windows ?? []).map(record => ({
            title: record.title,
            kind: t(({ document: "Document", compendium: "Compendium", sidebar: "Sidebar", settings: "Settings", settingsMenu: "SettingsMenu" })[record.kind]),
            icon: ({ document: "fa-regular fa-file-lines", compendium: "fa-solid fa-book-atlas", sidebar: "fa-solid fa-table-columns",
                settings: "fa-solid fa-gears", settingsMenu: "fa-solid fa-sliders" })[record.kind],
            dimensions: `${record.width} × ${record.height}`,
            coordinates: `${record.left}, ${record.top}`,
            missing: record.external && record.display && this.#details && !matchScreen(screens, record.display)
        }));
        const groups = new Map();
        for (const [index, record] of (preset?.windows ?? []).entries()) {
            const display = record.display;
            const key = record.external ? JSON.stringify(display ? [display.label, display.left, display.top, display.width, display.height] : "external") : "internal";
            if (!groups.has(key)) groups.set(key, {
                label: record.external ? (display?.label || t("External")) : t("Internal"),
                icon: record.external ? "fa-solid fa-display" : "fa-regular fa-window-maximize",
                subtitle: record.external && display ? `${display.width} × ${display.height}` : "",
                windows: []
            });
            groups.get(key).windows.push(windows[index]);
        }
        const savedDate = new Date(preset?.savedAt);
        return Object.assign(context, {
            presets: this.#store.presets.map(p => ({ ...p, selected: p.id === this.#store.activePresetId,
                summary: t("WindowCount", { count: p.windows.length }) })),
            hasPreset: Boolean(this.#preset), external: this.#external, internal: this.#internal, busy: this.#busy,
            restoreOnStartup: preset?.restoreOnStartup,
            sessionMode: this.#sessionMode,
            canForget: Boolean(this.#forgetSession),
            presetName: preset?.name ?? t("StartTitle"),
            savedAt: preset?.savedAt && Number.isFinite(savedDate.getTime())
                ? t("SavedAt", { date: savedDate.toLocaleString(game.i18n.lang, { dateStyle: "medium", timeStyle: "short" }) }) : "",
            externalCount: preset?.windows.filter(r => r.external).length ?? 0,
            internalCount: preset?.windows.filter(r => !r.external).length ?? 0,
            groups: [...groups.values()], windows,
            status: this.#status,
            toolsOpen: this.element?.querySelector("[data-external-tools]")?.open ?? (screens.length > 0),
            screens: this.#details ? t("ScreenCount", { count: screens.length }) : t("ScreensUnknown"),
        });
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const root = this.element.querySelector(".lazopt-wl-body");
        const updateCapture = () => {
            const empty = !this.#external && !this.#internal;
            root.querySelector('[data-action="save"]').disabled = this.#busy || empty;
            root.querySelector('[data-action="overwrite"]').disabled = this.#busy || empty || !this.#preset;
            const hint = root.querySelector("[data-capture-hint]");
            hint.textContent = t(empty ? "SelectTypes" : "CaptureHint");
            hint.classList.toggle("lazopt-wl-warning", empty);
        };
        updateCapture();
        this.#report(this.#status, this.#feedback);
        root.addEventListener("change", event => {
            if (this.#busy) return;
            const input = event.target;
            try {
                if (input.name === "external") this.#external = input.checked;
                else if (input.name === "internal") this.#internal = input.checked;
                else if (input.name === "restoreOnStartup" && this.#preset) {
                    const preset = this.#preset;
                    const nextStore = { ...this.#store, presets: this.#store.presets.map(entry =>
                        entry === preset ? { ...preset, restoreOnStartup: input.checked } : entry) };
                    try {
                        saveStore(nextStore);
                        this.#store = nextStore;
                    } catch (error) {
                        input.checked = preset.restoreOnStartup;
                        throw error;
                    }
                }
                updateCapture();
                this.#report("");
            } catch (error) { this.#error(error); }
        });
        root.querySelectorAll("button, select, input").forEach(element => {
            if (this.#busy) element.disabled = true;
        });
    }

    static #onAction(event, target) { return this.#run(target.dataset.action, target); }

    #error(error) {
        console.error("Laziriti Optimization | Window layouts", error);
        this.#report(t("Error", { message: error.message }), { state: "error" });
    }

    #report(message, feedback = { state: "success" }) {
        this.#status = message;
        this.#feedback = feedback;
        const root = this.element?.querySelector(".lazopt-wl-body");
        if (!root) return;
        const count = this.#preset?.windows.length;
        if (message) setToolStatus(root, message, feedback);
        else if (count) {
            const external = this.#preset.windows.filter(record => record.external).length;
            setToolStatus(root, t("Ready", { external, internal: count - external }));
        } else setToolStatus(root, t(this.#preset ? "NoWindows" : "EmptyTitle"), { state: "empty" });
    }

    async #text(initial) {
        return DialogV2.prompt({
            window: { title: t("PresetName") }, rejectClose: false,
            content: `<input type="text" name="name" value="${esc(initial)}" autofocus>`,
            ok: { label: t("Save"), callback: (_event, button) => button.form.elements.name.value.trim() }
        });
    }

    async #confirm(message) {
        return DialogV2.confirm({ window: { title: t("Confirm") }, content: `<p>${esc(message)}</p>`, rejectClose: false });
    }

    async #run(action, target) {
        if (this.#busy || this.#abort.signal.aborted) return;
        if (action === "selectPreset") {
            try {
                this.#report("");
                this.#select(target.dataset.preset);
                this.#persist();
                await this.render();
            } catch (error) { this.#error(error); }
            return;
        }
        // focus должен вызываться непосредственно из клика, пока действует пользовательская активация.
        if (action === "raise") {
            const windows = externalWindows();
            let requested = 0;
            for (const win of windows) {
                try { win.focus(); requested++; } catch (error) { console.warn(error); }
            }
            this.#report(t("RaiseResult", { count: requested }));
            return;
        }
        this.#busy = true;
        this.#report("");
        // Блокируем только содержимое: кнопки заголовка не входят в перерисовываемую часть окна.
        this.element.querySelector(".lazopt-wl-body").querySelectorAll("button, select, input")
            .forEach(e => { e.disabled = true; });
        try {
            const preset = this.#preset;
            switch (action) {
                case "forgetSession": {
                    if (this.#isStartupRestoring()) throw new Error(t("StartupInProgress"));
                    if (!await this.#confirm(t("ForgetConfirm")) || this.#abort.signal.aborted) break;
                    this.#forgetSession();
                    this.#report(t("Forgotten"));
                    break;
                }
                case "screens": {
                    this.#details = await screenDetails(true, message => this.#report(message, { state: "warning" })) ?? this.#details;
                    if (typeof window.getScreenDetails !== "function" || !window.isSecureContext) {
                        this.#report(t("ScreensUnsupported"), { state: "warning" });
                    }
                    break;
                }
                case "save":
                case "overwrite": {
                    if (!this.#external && !this.#internal) throw new Error(t("SelectTypes"));
                    if (action === "overwrite" && !preset) break;
                    // Сохранение не требует разрешения браузера: без него пишем абсолютные координаты.
                    this.#details = await screenDetails() ?? this.#details;
                    const { records, skipped } = collect({ external: this.#external, internal: this.#internal }, this.#details);
                    if (!records.length) throw new Error(t("NoWindows"));
                    const name = action === "save" ? await this.#text(t("DefaultName", { count: this.#store.presets.length + 1 })) : preset.name;
                    if (!name || this.#abort.signal.aborted) break;
                    if (action === "overwrite" && !await this.#confirm(t("OverwriteConfirm", { name }))) break;
                    if (this.#abort.signal.aborted) break;
                    const saved = { id: preset?.id, name, windows: records, savedAt: new Date().toISOString(),
                        external: this.#external, internal: this.#internal };
                    if (action === "save") {
                        saved.id = foundry.utils.randomID();
                        saved.restoreOnStartup = false;
                        this.#store.presets.push(saved);
                    } else Object.assign(preset, saved);
                    this.#store.activePresetId = saved.id;
                    this.#persist();
                    this.#report(t("Saved", { count: records.length }));
                    if (skipped.length) {
                        this.#report(`${this.#status} ${t("Skipped", { count: skipped.length })}`, { state: "warning" });
                        console.warn("Laziriti Optimization | Window layouts: skipped", skipped);
                    }
                    break;
                }
                case "rename": {
                    if (!preset) break;
                    const name = await this.#text(preset.name);
                    if (name && !this.#abort.signal.aborted) { preset.name = name; this.#persist(); }
                    break;
                }
                case "delete": {
                    if (!preset || !await this.#confirm(t("DeleteConfirm", { name: preset.name })) || this.#abort.signal.aborted) break;
                    this.#store.presets = this.#store.presets.filter(p => p !== preset);
                    this.#select(null);
                    this.#persist();
                    break;
                }
                case "restore": {
                    if (this.#isStartupRestoring()) throw new Error(t("StartupInProgress"));
                    if (!preset?.windows.length) throw new Error(t("NoWindows"));
                    const progress = (done, total) => this.#report(t("Progress", { done, total }),
                        { state: "loading", done, total });
                    progress(0, preset.windows.length);
                    // Отказ в доступе к мониторам не мешает попытке восстановления по абсолютным координатам.
                    if (preset.windows.some(r => r.external)) this.#details = await screenDetails() ?? this.#details;
                    const result = await restore(preset, this.#details, this.#abort.signal, progress);
                    if (!this.#abort.signal.aborted) {
                        this.#report(t("Restored", result), { state: result.failed || result.inaccurate ? "warning" : "success" });
                    }
                    break;
                }
                case "closeExternal": {
                    const windows = externalWindows();
                    if (!windows.length) throw new Error(t("NoWindows"));
                    if (!await this.#confirm(t("CloseConfirm", { count: windows.length })) || this.#abort.signal.aborted) break;
                    // Закрываем приложения через Foundry, чтобы сработали штатные проверки несохранённых форм.
                    for (const descriptor of foundry.applications.detached.windows.values()) {
                        if (!windows.includes(descriptor.window)) continue;
                        for (const app of [...descriptor.applications.values()]) {
                            if (this.#abort.signal.aborted) break;
                            if (app.rendered) await app.close();
                        }
                    }
                    const remaining = windows.filter(win => !win.closed).length;
                    this.#report(t("Closed", { count: windows.length - remaining, remaining }), { state: remaining ? "warning" : "success" });
                    break;
                }
            }
        } catch (error) { this.#error(error); }
        finally {
            this.#busy = false;
            if (!this.#abort.signal.aborted && this.rendered) await this.render();
        }
    }

    cancel() { this.#abort.abort(); }
}
