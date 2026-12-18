import { MODULE_ID } from "../../../constants.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { interfaceScale } from "../../../utils/applications.js";
import { pickerPath, scanMediaFolders } from "../../../utils/file-picker-scan.js";
import { escapeHTML as esc } from "../../../utils/html.js";
import { imageFileName, imageName, importImages } from "./model.js";
import { I18N_KEY, builtins, loadPreferences, normalizePreset, savePreferences, t } from "./preferences.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const PAGE_SIZE = 36;
const GRID_LABELS = {
    GRIDLESS: "GridGridless", SQUARE: "GridSquare",
    HEXODDR: "GridHexOddR", HEXEVENR: "GridHexEvenR",
    HEXODDQ: "GridHexOddQ", HEXEVENQ: "GridHexEvenQ"
};

export class SceneImportApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-scene-import",
        classes: ["lazopt-scene-import"],
        window: { title: `${I18N_KEY}.Name`, icon: "fa-solid fa-images", resizable: true },
        position: { width: 820, height: 760 }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/scene-import.hbs` } };

    #prefs = loadPreferences();
    #builtins = builtins();
    #images = [];
    #selected = new Set();
    #matches = [];
    #page = 0;
    #operation;
    #scanMessage;
    #rootName;
    #child;
    #closed = false;

    get #form() { return this.element?.querySelector(".lazopt-scene-import-form"); }
    get #fields() { return this.#form.elements; }
    get #preset() {
        const { preset, presets } = this.#prefs;
        return Object.hasOwn(this.#builtins, preset) ? this.#builtins[preset] : presets[preset];
    }

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 24);
        config.position.height = Math.min(config.position.height, window.innerHeight - 24);
        return config;
    }

    #refreshFolders() {
        const select = this.#fields.folder;
        const selected = select.value;
        const folderPath = folder => folder.folder ? `${folderPath(folder.folder)} / ${folder.name}` : folder.name;
        const folders = game.folders.filter(folder => folder.type === "Scene")
            .map(folder => ({ id: folder.id, name: folderPath(folder) }))
            .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
        const defaults = Array.from(select.options).slice(0, 2);
        select.replaceChildren(...defaults, ...folders.map(folder => new Option(folder.name, folder.id)));
        select.value = selected === "" || folders.some(folder => folder.id === selected) ? selected : "auto";
    }

    async _prepareContext(options) {
        return {
            ...await super._prepareContext(options), ...this.#prefs,
            minGrid: CONST.GRID_MIN_SIZE,
            gridTypes: Object.entries(CONST.GRID_TYPES).map(([key, value]) => ({ key: `SCENE.${GRID_LABELS[key]}`, value })),
            fogModes: Object.entries(CONST.FOG_EXPLORATION_MODES)
                .map(([key, value]) => ({ key: `SCENE.FIELDS.fog.MODES.${key}`, value }))
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.#form;
        form.addEventListener("submit", event => event.preventDefault());
        form.addEventListener("click", event => {
            const button = event.target.closest("[data-import-action]");
            if (button) void this.#action(button).catch(error => this.#error("OperationError", error));
        });
        form.addEventListener("input", event => {
            if (event.target.name === "search") this.#filter();
        });
        form.addEventListener("change", event => {
            const input = event.target;
            if (input.hasAttribute("data-image")) {
                if (input.checked) this.#selected.add(Number(input.dataset.image));
                else this.#selected.delete(Number(input.dataset.image));
                this.#updateControls();
            } else if (input.name === "preset") {
                this.#prefs.preset = input.value;
                this.#showPreset();
                this.#save();
            } else if (input.name === "recursive") void this.#scan();
            else if (input.name === "prefix" || input.name === "suffix") this.#save();
        });
        this.#showPreset();
        this.#refreshFolders();
        this.#updateSource();
        this.#filter();
        if (options.isFirstRender && this.#prefs.path) void this.#scan();
    }

    async close(options) {
        this.#closed = true;
        this.#operation?.abort();
        if (this.#child) void this.#child.close({ animate: false });
        return super.close(options);
    }

    async #action(button) {
        const action = button.dataset.importAction;
        if (action === "stop") return this.#operation?.abort();
        if (this.#operation || this.#closed) return;
        switch (action) {
            case "browse": return this.#browse();
            case "scan": return this.#scan();
            case "reset-search":
                this.#fields.search.value = "";
                this.#fields.search.focus();
                return this.#filter();
            case "all": case "none": case "invert":
                for (const image of this.#matches) {
                    if (action === "all" || (action === "invert" && !this.#selected.has(image.id))) this.#selected.add(image.id);
                    else this.#selected.delete(image.id);
                }
                return this.#renderGallery();
            case "prev": case "next":
                this.#page += action === "prev" ? -1 : 1;
                return this.#renderGallery();
            case "preview": {
                const image = this.#images[Number(button.dataset.id)];
                await this.#openChild(new foundry.applications.apps.ImagePopout({
                    src: image.path, window: { title: t("Preview"), controls: [] }
                }));
                return;
            }
            case "save-as": return this.#savePreset(true);
            case "save": return this.#savePreset(false);
            case "delete": return this.#deletePreset();
            case "import": return this.#import();
        }
    }

    async #openChild(app) {
        const previous = this.#child;
        this.#child = app;
        app.addEventListener("close", () => {
            if (this.#child === app) this.#child = null;
        }, { once: true });
        try {
            if (previous) await previous.close({ animate: false });
            if (this.#closed || this.#child !== app) return;
            await app.render({ force: true });
            if (this.#closed || this.#child !== app) await app.close({ animate: false });
        } catch (error) {
            if (this.#child === app) this.#child = null;
            throw error;
        }
    }

    async #browse() {
        const { source, path, bucket } = this.#prefs;
        const Picker = foundry.applications.apps.FilePicker.implementation;
        if (this.#child instanceof Picker) {
            if (this.#child.rendered) this.#child.bringToFront();
            return;
        }
        const picker = new Picker({
            type: "folder", allowUpload: false, current: path && `${path.replace(/\/+$/, "")}/`,
            callback: (value, app) => {
                if (this.#closed || this.#child !== app || this.#operation) return;
                this.#prefs.source = app.activeSource;
                this.#prefs.bucket = app.source.bucket ?? null;
                this.#prefs.path = value === app.target ? pickerPath(value, app.activeSource) : value;
                this.#updateSource();
                void this.#scan();
            }
        });
        if (path && picker.sources[source]) {
            picker.activeSource = source;
            picker.source.target = path === "/" ? "" : path;
            if (source === "s3") picker.source.bucket = bucket;
        }
        await this.#openChild(picker);
    }

    #updateSource() {
        const { source, bucket, path } = this.#prefs;
        this.#fields.path.value = path ? `${bucket ? `${source} · ${bucket}` : source} · ${path}` : "";
    }

    #save() {
        Object.assign(this.#prefs, {
            prefix: this.#fields.prefix.value, suffix: this.#fields.suffix.value, recursive: this.#fields.recursive.checked
        });
        try { savePreferences(this.#prefs); }
        catch (error) { this.#error("StorageError", error); }
    }

    async #scan() {
        if (this.#closed || this.#operation) return;
        this.#save();
        if (!this.#prefs.path) return;
        const operation = this.#begin("Scanning");
        this.#scanMessage = null;
        this.#images = [];
        this.#selected.clear();
        this.#filter();
        try {
            const Picker = foundry.applications.apps.FilePicker.implementation;
            const scan = await scanMediaFolders(this.#prefs, {
                browse: (...args) => Picker.browse(...args),
                extensions: Object.keys(CONST.IMAGE_FILE_EXTENSIONS), signal: operation.signal,
                onProgress: count => this.#status(t("Scanned", { count }))
            });
            this.#rootName = scan.base.at(-1) ?? scan.bucket;
            this.#images = scan.entries.flatMap(({ paths, relative }) => paths.map(path => {
                const name = imageName(path);
                const file = imageFileName(path).replaceAll("_", " ");
                return { path, relative, name, label: [...relative, file].join(" / ") };
            })).sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang, { numeric: true }))
                .map((image, id) => ({ ...image, id }));
            this.#selected = new Set(this.#images.map(image => image.id));
            this.#filter();
            this.#status(t("Found", { count: this.#images.length }), scan.failures,
                scan.failures.length ? "warning" : this.#images.length ? "idle" : "empty");
        } catch (error) {
            this.#scanMessage = operation.signal.aborted ? "Stopped" : "Retry";
            if (operation.signal.aborted) this.#status(t("Stopped"), [], "warning");
            else this.#error("ScanError", error);
        } finally {
            this.#end();
        }
    }

    #filter() {
        this.#page = 0;
        const search = this.#fields.search.value.trim().toLocaleLowerCase();
        this.#matches = this.#images.filter(image => image.label.toLocaleLowerCase().includes(search));
        this.#renderGallery();
    }

    #renderGallery() {
        const start = this.#page * PAGE_SIZE;
        const gallery = this.#form.querySelector("[data-gallery]");
        gallery.innerHTML = this.#matches.slice(start, start + PAGE_SIZE).map(({ id, label, path }) => `
            <div class="lazopt-scene-import-card">
                <label title="${esc(label)}">
                    <img src="${esc(path)}" alt="" loading="lazy" decoding="async">
                    <span><input type="checkbox" data-image="${id}" ${this.#selected.has(id) ? "checked" : ""}>
                    <span>${esc(label)}</span></span>
                </label>
                <button type="button" data-import-action="preview" data-id="${id}" title="${esc(t("Preview"))}"
                    aria-label="${esc(t("Preview"))}"><i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i></button>
            </div>`).join("");
        this.#form.querySelector("[data-page]").textContent = this.#matches.length
            ? t("Page", { page: this.#page + 1, total: Math.ceil(this.#matches.length / PAGE_SIZE) }) : "";
        this.#updateControls();
    }

    #updateControls() {
        const form = this.#form;
        const button = action => form.querySelector(`[data-import-action="${action}"]`);
        const empty = form.querySelector("[data-empty]");
        empty.hidden = Boolean(this.#operation || this.#matches.length);
        if (!empty.hidden) {
            const key = this.#images.length ? "NoMatches" : this.#scanMessage ?? (this.#prefs.path ? "NoFiles" : "NoSource");
            empty.querySelector("span").textContent = t(key);
            button("reset-search").hidden = !this.#images.length;
        }
        form.querySelector("[data-controls]").disabled = Boolean(this.#operation);
        button("stop").hidden = !this.#operation;
        button("stop").disabled = this.#operation?.signal.aborted ?? false;
        button("scan").disabled = !this.#prefs.path;
        form.querySelector("[data-pagination]").hidden = !this.#images.length;
        button("prev").disabled = this.#page <= 0;
        button("next").disabled = (this.#page + 1) * PAGE_SIZE >= this.#matches.length;
        for (const action of ["all", "none", "invert"]) button(action).disabled = !this.#matches.length;
        button("import").disabled = Boolean(this.#operation) || !this.#selected.size;
        button("import").querySelector("span").textContent = t("Import", { count: this.#selected.size });
        form.querySelector("[data-count]").textContent = t("Selection", {
            filtered: this.#matches.length, total: this.#images.length, selected: this.#selected.size
        });
    }

    #showPreset() {
        const { preset, presets } = this.#prefs;
        const fields = this.#fields;
        fields.preset.replaceChildren(...Object.entries({ ...this.#builtins, ...presets })
            .map(([id, data]) => new Option(data.label, id, false, id === preset)));
        const data = this.#preset;
        this.#form.querySelector("[data-preset-description]").textContent = data.desc;
        for (const name of ["save", "delete"]) {
            this.#form.querySelector(`[data-import-action="${name}"]`).hidden = Boolean(data.builtin);
        }
        fields.label.value = data.builtin ? "" : data.label;
        fields.desc.value = data.desc;
        for (const name of ["backgroundColor", "padding", "fogMode", "globalLightThreshold", "darknessLevel"]) {
            fields[name].value = data[name] ?? "";
        }
        for (const name of ["tokenVision", "navigation", "globalLight", "darknessLock"]) fields[name].checked = data[name];
        fields.gridType.value = data.grid.type;
        fields.gridSize.value = data.grid.size;
    }

    #readPreset() {
        const fields = this.#fields;
        const controls = ["padding", "gridSize", "globalLightThreshold", "darknessLevel"];
        const invalid = controls.find(name => !fields[name].validity.valid);
        if (invalid) {
            this.#form.querySelector("[data-editor]").open = true;
            fields[invalid].reportValidity();
            return null;
        }
        return normalizePreset({
            label: fields.label.value, desc: fields.desc.value, backgroundColor: fields.backgroundColor.value,
            padding: fields.padding.valueAsNumber, grid: { type: Number(fields.gridType.value), size: fields.gridSize.valueAsNumber },
            tokenVision: fields.tokenVision.checked, navigation: fields.navigation.checked, fogMode: Number(fields.fogMode.value),
            globalLight: fields.globalLight.checked, globalLightThreshold: fields.globalLightThreshold.valueAsNumber,
            darknessLevel: fields.darknessLevel.valueAsNumber, darknessLock: fields.darknessLock.checked
        });
    }

    #savePreset(copy) {
        const data = this.#readPreset();
        if (!data || (!copy && this.#preset.builtin)) return;
        if (!data.label) data.label = this.#preset.label;
        if (copy && data.label === this.#preset.label) {
            const label = t("Copy", { name: data.label });
            const used = new Set(Object.values(this.#prefs.presets).map(preset => preset.label));
            data.label = label;
            for (let n = 2; used.has(data.label); n++) data.label = `${label} ${n}`;
        }
        const id = copy ? foundry.utils.randomID() : this.#prefs.preset;
        this.#prefs.presets[id] = data;
        this.#prefs.preset = id;
        this.#showPreset();
        this.#save();
    }

    async #deletePreset() {
        const id = this.#prefs.preset;
        if (this.#preset.builtin) return;
        await this.#openChild(new DialogV2({
            window: { title: t("Delete") }, modal: true,
            content: `<p>${esc(t("ConfirmDelete", { name: this.#preset.label }))}</p>`,
            buttons: [
                { action: "cancel", label: "COMMON.Cancel", default: true },
                { action: "delete", label: t("Delete"), callback: () => {
                    if (this.#closed || this.#operation) return;
                    delete this.#prefs.presets[id];
                    this.#prefs.preset = "default";
                    this.#showPreset();
                    this.#save();
                } }
            ]
        }));
    }

    #begin(key) {
        const operation = this.#operation = new AbortController();
        operation.signal.addEventListener("abort", () => {
            if (!this.#closed) {
                this.#status(t("Stopping"));
                this.#updateControls();
            }
        }, { once: true });
        this.#status(t(key));
        this.#updateControls();
        return operation;
    }

    #end() {
        this.#operation = null;
        if (!this.#closed) {
            this.#updateControls();
        }
    }

    #status(message, failures = [], state = "loading", progress = {}) {
        if (this.#closed) return;
        setToolStatus(this.#form, message, {
            state, ...progress, details: failures.map(({ path, error }) => `${path} — ${error.message ?? error}`)
        });
    }

    #error(key, error) {
        console.error("Laziriti Optimization | Scene import", error);
        this.#status(t(key, { error: error.message ?? error }), [], "error");
    }

    async #import() {
        if (!this.#selected.size) return;
        const preset = this.#readPreset();
        if (!preset) return;
        this.#save();
        const target = this.#fields.folder.value;
        const root = target === "auto" ? this.#rootName || t("DefaultFolder") : null;
        const folder = target === "auto" ? null : target || null;
        const images = this.#images.filter(image => this.#selected.has(image.id));
        const operation = this.#begin("Importing");
        const total = images.length;
        try {
            const result = await importImages(images, {
                preset, root, folder, prefix: this.#prefs.prefix, suffix: this.#prefs.suffix
            }, {
                signal: operation.signal, onProgress: done => {
                    if (operation.signal.aborted) return;
                    this.#status(t("Progress", { done, total }), [], "loading", { done, total });
                }
            });
            this.#status(t(operation.signal.aborted ? "StoppedResult" : "Result", {
                created: result.created, skipped: result.skipped, failed: result.failures.length
            }), result.failures, operation.signal.aborted ? "warning"
                : result.failures.length === total ? "error" : result.failures.length ? "warning" : "success");
            if (!this.#closed) this.#refreshFolders();
        } catch (error) {
            this.#error("OperationError", error);
        } finally {
            this.#end();
        }
    }
}
