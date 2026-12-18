import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { interfaceScale } from "../../../utils/applications.js";
import { importAudioFolders, pickerPath, scanAudioFolders, trackName } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const KEY = `${MODULE_ID}.audioImport.preferences`;
const LEGACY_KEY = "audio-importer-v2-settings";
const i18nKey = "LAZOPT.Features.audioImport";
const t = (key, data) => data ? game.i18n.format(`${i18nKey}.UI.${key}`, data)
    : game.i18n.localize(`${i18nKey}.UI.${key}`);

function loadPreferences() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY)); }
    catch { saved = null; }
    const source = game.data.files.storages.includes(saved?.source) ? saved.source : game.data.files.storages[0];
    const bucket = source === "s3" && typeof saved?.bucket === "string" ? saved.bucket : null;
    const path = saved?.path ?? saved?.lastPath;
    return {
        source, bucket,
        path: source === saved?.source && typeof path === "string" ? path : "",
        recursive: saved?.recursive !== false, cleanNames: saved?.cleanNames !== false,
        repeat: saved?.repeat === true,
        mode: Object.values(CONST.PLAYLIST_MODES).includes(saved?.mode) ? saved.mode : CONST.PLAYLIST_MODES.SEQUENTIAL,
        channel: Object.hasOwn(CONST.AUDIO_CHANNELS, saved?.channel) ? saved.channel : "music",
        volume: Number.isFinite(saved?.volume) ? Math.min(1, Math.max(0, saved.volume)) : 0.5,
        fade: Number.isSafeInteger(saved?.fade) ? Math.min(10000, Math.max(0, saved.fade)) : 1000
    };
}

export class AudioImportApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-audio-import",
        classes: ["lazopt-audio-import"],
        window: { title: `${i18nKey}.Name`, icon: "fa-solid fa-file-import", resizable: true },
        position: { width: 595, height: "auto" }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/audio-import.hbs` } };

    #prefs = loadPreferences();
    #scan = null;
    #operation = null;
    #picker = null;
    #closed = false;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 24);
        return config;
    }

    async _prepareContext(options) {
        const prefs = this.#prefs;
        return {
            ...await super._prepareContext(options),
            ...prefs,
            modes: ["Sequential", "Shuffle", "Simultaneous", "Disabled"].map(label => {
                const value = CONST.PLAYLIST_MODES[label.toUpperCase()];
                return { value, label: `PLAYLIST.Mode${label}`, selected: value === prefs.mode };
            }),
            channels: Object.entries(CONST.AUDIO_CHANNELS)
                .map(([value, label]) => ({ value, label, selected: value === prefs.channel }))
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.#form;
        form.querySelector("[data-browse]").addEventListener("click", () => void this.#browse());
        form.querySelector("[data-scan]").addEventListener("click", () => void this.#scanFolder());
        form.querySelector("[data-stop]").addEventListener("click", () => {
            this.#operation?.abort();
            this.#updateControls();
            setToolStatus(form, t("Stopping"), { state: "loading" });
        });
        form.querySelector("[data-close]").addEventListener("click", () => void this.close());
        form.querySelector("[data-toggle-all]").addEventListener("click", () => {
            const selected = this.#scan.entries.some(entry => !entry.selected);
            for (const check of form.querySelectorAll("[data-entry]")) {
                check.checked = this.#scan.entries[Number(check.dataset.entry)].selected = selected;
            }
            this.#updateSelection();
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            void this.#import();
        });
        form.elements.path.addEventListener("keydown", event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void this.#scanFolder();
        });
        form.elements.path.addEventListener("input", () => this.#invalidate());
        form.elements.volume.addEventListener("input", () => this.#updateVolume());
        form.addEventListener("change", event => {
            const input = event.target;
            if (input.hasAttribute("data-entry")) {
                this.#scan.entries[Number(input.dataset.entry)].selected = input.checked;
                this.#updateSelection();
                return;
            }
            this.#save();
            if (input.name === "recursive") void this.#scanFolder();
            if (input.name === "cleanNames") this.#renderPreview();
        });
        this.#updateSource();
        this.#updateVolume();
        this.#renderPreview();
        this.#updateControls();
        if (options.isFirstRender && this.#prefs.path) void this.#scanFolder();
    }

    async close(options) {
        this.#closed = true;
        this.#operation?.abort();
        const picker = this.#picker;
        this.#picker = null;
        if (picker) void picker.close({ animate: false });
        return super.close(options);
    }

    get #form() { return this.element?.querySelector(".lazopt-audio-import-form"); }

    #save() {
        const fields = this.#form.elements;
        Object.assign(this.#prefs, {
            path: fields.path.value.trim(), recursive: fields.recursive.checked,
            cleanNames: fields.cleanNames.checked, repeat: fields.repeat.checked,
            mode: Number(fields.mode.value), channel: fields.channel.value,
            volume: fields.volume.valueAsNumber, fade: fields.fade.valueAsNumber || 0
        });
        try {
            localStorage.setItem(KEY, JSON.stringify(this.#prefs));
        } catch (error) {
            console.debug("Laziriti Optimization | Audio import preferences", error);
        }
    }

    #updateSource() {
        const { source, bucket } = this.#prefs;
        this.#form.querySelector("[data-source]").textContent = t("Source", {
            source: bucket ? `${source} · ${bucket}` : source
        });
    }

    #updateVolume() {
        const form = this.#form;
        form.querySelector("output").value = `${Math.round(form.elements.volume.valueAsNumber * 100)}%`;
    }

    async #browse() {
        if (this.#closed || this.#operation) return;
        if (this.#picker) {
            if (this.#picker.rendered) this.#picker.bringToFront();
            return;
        }
        const { source, bucket } = this.#prefs;
        const current = this.#form.elements.path.value.trim();
        try {
            const Picker = foundry.applications.apps.FilePicker.implementation;
            const picker = new Picker({
                type: "folder", allowUpload: false, current: current ? `${current.replace(/\/+$/, "")}/` : "",
                callback: (path, app) => {
                    if (this.#closed || this.#picker !== app) return;
                    this.#prefs.source = app.activeSource;
                    this.#prefs.bucket = app.source.bucket ?? null;
                    this.#form.elements.path.value = path === app.target ? pickerPath(path, app.activeSource) : path;
                    this.#updateSource();
                    this.#save();
                    void this.#scanFolder({ fromPicker: true });
                }
            });
            if (current && picker.sources[source]) {
                picker.activeSource = source;
                picker.source.target = current === "/" ? "" : current;
                if (source === "s3") picker.source.bucket = bucket;
            }
            this.#picker = picker;
            this.#updateControls();
            picker.addEventListener("close", () => {
                if (this.#picker !== picker) return;
                this.#picker = null;
                this.#updateControls();
            }, { once: true });
            await picker.render({ force: true });
            if (this.#closed) await picker.close({ animate: false });
        } catch (error) {
            this.#picker = null;
            if (!this.#closed) {
                this.#updateControls();
                this.#error("PickerError", error);
            }
        }
    }

    #invalidate() {
        this.#scan = null;
        this.#renderPreview();
        this.#updateControls();
    }

    async #scanFolder({ fromPicker = false } = {}) {
        if (this.#closed || this.#operation || (this.#picker && !fromPicker)) return;
        this.#save();
        const location = { ...this.#prefs };
        this.#invalidate();
        if (!location.path) return;
        const operation = this.#beginOperation();
        this.#form.querySelector("[data-empty]").hidden = true;
        setToolStatus(this.#form, t("Scanning"), { state: "loading" });
        try {
            const Picker = foundry.applications.apps.FilePicker.implementation;
            this.#scan = await scanAudioFolders(location, {
                browse: (source, path, options) => Picker.browse(source, path, options),
                extensions: Object.keys(CONST.AUDIO_FILE_EXTENSIONS), signal: operation.signal,
                onProgress: count => setToolStatus(this.#form, t("Scanned", { count }), { state: "loading" })
            });
            if (this.#closed) return;
            this.#renderPreview();
        } catch (error) {
            if (this.#closed) return;
            const stopped = operation.signal.aborted;
            const message = t(stopped ? "ScanStopped" : "ScanError");
            this.#form.querySelector("[data-empty] span").textContent = message;
            if (stopped) setToolStatus(this.#form, t("NeedScan"), { state: "warning" });
            else this.#error("ScanError", error);
        } finally {
            this.#endOperation();
        }
    }

    #renderPreview() {
        const form = this.#form;
        const list = form.querySelector("[data-preview]");
        const doc = form.ownerDocument;
        const entries = this.#scan?.entries ?? [];
        const rows = doc.createDocumentFragment();
        for (const [index, entry] of entries.entries()) {
            const row = doc.createElement("li");
            const label = doc.createElement("label");
            label.className = "lazopt-choice";
            const check = doc.createElement("input");
            check.type = "checkbox";
            check.dataset.entry = index;
            check.checked = entry.selected;
            const name = doc.createElement("span");
            name.textContent = entry.relative.join("/") || this.#rootName();
            const count = doc.createElement("small");
            count.className = "lazopt-badge";
            count.textContent = t("TrackCount", { count: entry.paths.length });
            label.append(check, name, count);
            const names = doc.createElement("small");
            const sampleSize = 4;
            const sample = entry.paths.slice(0, sampleSize).map(path => trackName(path, form.elements.cleanNames.checked));
            const remaining = entry.paths.length - sampleSize;
            if (remaining > 0) sample.push(t("More", { count: remaining }));
            names.textContent = sample.join(" · ");
            name.append(names);
            row.append(label);
            rows.append(row);
        }
        list.replaceChildren(rows);
        const empty = form.querySelector("[data-empty]");
        empty.hidden = entries.length > 0 || Boolean(this.#operation && !this.#scan);
        empty.querySelector("span").textContent = t(this.#scan ? (this.#scan.failures.length ? "Partial" : "Empty") : "ChooseFolder");

        const failures = this.#scan?.failures ?? [];
        const warning = form.querySelector("[data-warnings]");
        if (!this.#scan) warning.open = false;
        warning.hidden = !failures.length;
        warning.querySelector("summary").textContent = t("ScanWarnings", { count: failures.length });
        warning.querySelector("p").textContent = failures.map(({ path, error }) => `${path} — ${error.message ?? error}`).join("\n");
        this.#updateSelection();
    }

    #rootName() {
        return this.#scan?.base.at(-1) ?? this.#scan?.bucket ?? t("Root");
    }

    #updateSelection(refreshStatus = true) {
        const form = this.#form;
        const entries = this.#scan?.entries ?? [];
        const chosen = entries.filter(entry => entry.selected);
        const count = chosen.reduce((total, entry) => total + entry.paths.length, 0);
        form.querySelector("[data-count]").textContent = this.#scan ? entries.length : "";
        const toggle = form.querySelector("[data-toggle-all]");
        toggle.hidden = !entries.length;
        toggle.textContent = t(chosen.length === entries.length ? "ClearSelection" : "SelectAll");
        toggle.disabled = Boolean(this.#operation || this.#picker);
        form.querySelector('[type="submit"]').disabled = toggle.disabled || !chosen.length;
        if (!refreshStatus) return;
        if (chosen.length) setToolStatus(form, t("Selection", { folders: chosen.length, tracks: count }));
        else if (this.#scan?.failures.length && !entries.length) {
            setToolStatus(form, t("ScanWarnings", { count: this.#scan.failures.length }), { state: "warning" });
        } else {
            const key = entries.length ? "NeedSelection" : this.#scan ? "Empty"
                : form.elements.path.value.trim() ? "NeedScan" : "NeedPath";
            setToolStatus(form, t(key), { state: "empty" });
        }
    }

    #error(key, error) {
        console.error("Laziriti Optimization | Audio import", error);
        setToolStatus(this.#form, t(key), { state: "error", details: [error?.message ?? String(error)] });
    }

    #updateControls() {
        const form = this.#form;
        const busy = Boolean(this.#operation || this.#picker);
        for (const fieldset of form.querySelectorAll("fieldset")) fieldset.disabled = busy;
        form.querySelector("[data-scan]").disabled = busy || !form.elements.path.value.trim();
        const stop = form.querySelector("[data-stop]");
        stop.hidden = !this.#operation;
        stop.disabled = Boolean(this.#operation?.signal.aborted);
        form.querySelector("[data-close]").hidden = !stop.hidden;
        this.#updateSelection(false);
    }

    #beginOperation() {
        this.#operation = new AbortController();
        this.#updateControls();
        return this.#operation;
    }

    #endOperation() {
        this.#operation = null;
        if (this.#closed) return;
        this.#form.querySelector("[data-empty]").hidden = Boolean(this.#scan?.entries.length);
        this.#updateControls();
    }

    async #import() {
        if (this.#closed || this.#operation || this.#picker || !this.#scan?.entries.some(entry => entry.selected)) return;
        if (!this.#form.reportValidity()) return;
        this.#save();
        const operation = this.#beginOperation();
        let added = 0;
        setToolStatus(this.#form, t("Preparing"), { state: "loading" });
        try {
            const stats = await importAudioFolders(this.#scan, { ...this.#prefs }, {
                signal: operation.signal, fallbackName: t("Root"),
                onWritten: count => { added = count; },
                onProgress: (name, done, total) => {
                    setToolStatus(this.#form, t("Importing", { name, current: done + 1, total }),
                        { state: "loading", done, total });
                }
            });
            if (!this.#closed) setToolStatus(this.#form, stats ? t("Summary", stats) : t("Busy"),
                { state: stats ? "success" : "warning" });
        } catch (error) {
            if (this.#closed) return;
            if (error === operation.signal.reason) setToolStatus(this.#form, t("Stopped", { added }), { state: "warning" });
            else this.#error("ImportError", error);
        } finally {
            this.#endOperation();
        }
    }
}
