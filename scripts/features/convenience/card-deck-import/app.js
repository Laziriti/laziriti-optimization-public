import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { interfaceScale } from "../../../utils/applications.js";
import { pickerPath, scanMediaFolders } from "../../../utils/file-picker-scan.js";
import { escapeHTML } from "../../../utils/html.js";
import { cardName, deckData, deckImages, prettyCardName } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const I18N_KEY = "LAZOPT.Features.cardDeckImport";
const FLAG = "cardDeckImport";
const PREVIEW_LIMIT = 12;
let writing = false;

export const t = (key, data) => data ? game.i18n.format(`${I18N_KEY}.UI.${key}`, data)
    : game.i18n.localize(`${I18N_KEY}.UI.${key}`);

export function canImportDeck() {
    return game.user.can("FILES_BROWSE") && CONFIG.Cards.documentClass.canUserCreate(game.user);
}

function loadPreferences() {
    let stored = game.user.getFlag(MODULE_ID, FLAG) ?? game.user.getFlag("world", "cardDeckCreator");
    if (!stored) {
        try { stored = JSON.parse(localStorage.getItem("card-deck-creator.settings")); }
        catch { /* Старые настройки могут быть недоступны в этом браузере. */ }
    }
    const sources = game.data.files.storages;
    const savedSource = sources.includes(stored?.source);
    return {
        source: savedSource ? stored.source : sources.includes("data") ? "data" : sources[0],
        bucket: stored?.source === "s3" && savedSource && typeof stored.bucket === "string" ? stored.bucket : null,
        path: (savedSource || !stored?.source) ? stored?.path ?? stored?.lastFolder ?? "" : "",
        backImage: stored?.backImage ?? "",
        folderId: stored?.folderId ?? "",
        recursive: stored?.recursive === true,
        prettyNames: stored?.prettyNames !== false,
        shuffle: stored?.shuffle === true,
        openSheet: stored?.openSheet !== false
    };
}

function makeIcon(name) {
    const icon = document.createElement("i");
    icon.className = `fa-solid ${name}`;
    icon.ariaHidden = "true";
    return icon;
}

export class CardDeckImportApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-card-deck-import",
        classes: ["lazopt-card-deck-import"],
        window: { title: `${I18N_KEY}.Name`, icon: "fa-solid fa-cards", resizable: true },
        position: { width: 600, height: 690 }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/card-deck-import.hbs` } };

    #prefs = loadPreferences();
    #scanRequest;
    #scanIssue;
    #result;
    #images = [];
    #backReady = false;
    #busy = false;
    #child;
    #closed = false;

    get #form() { return this.element?.querySelector(".lazopt-card-deck-import-form"); }
    get #fields() { return this.#form.elements; }

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 16);
        config.position.height = Math.min(config.position.height, window.innerHeight - 16);
        return config;
    }

    async _prepareContext(options) {
        const folders = game.folders.filter(folder => folder.type === "Cards")
            .map(folder => ({
                id: folder.id,
                name: [...folder.ancestors].reverse().map(parent => parent.name).concat(folder.name).join(" / ")
            }))
            .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }));
        return { ...await super._prepareContext(options), ...this.#prefs, folders };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        if (this.#closed) return;
        const form = this.#form;
        this.#fields.folderId.value = context.folders.some(folder => folder.id === this.#prefs.folderId)
            ? this.#prefs.folderId : "";

        form.addEventListener("submit", event => {
            event.preventDefault();
            void this.#create();
        });
        form.addEventListener("click", event => {
            const action = event.target.closest("[data-deck-action]")?.dataset.deckAction;
            if (action === "close") void this.close();
            if (this.#busy) return;
            if (action === "pick-folder" || action === "pick-back") void this.#pick(action === "pick-folder");
            if (action === "scan") void this.#scan();
        });
        form.addEventListener("input", event => {
            if (event.target.name === "path") {
                this.#resetScan();
                this.#renderCards();
            }
            if (event.target.name === "backImage") {
                const image = form.querySelector("[data-back-preview] img");
                this.#backReady = event.target.value.trim() === form.dataset.backPath && Boolean(image?.naturalWidth);
                event.target.removeAttribute("aria-invalid");
                form.querySelector("[data-back-status]").textContent = "";
                this.#updateControls();
                this.#renderScanStatus();
            }
        });
        form.addEventListener("change", event => {
            if (["path", "recursive"].includes(event.target.name)) void this.#scan();
            if (event.target.name === "backImage") this.#renderBack();
            if (event.target.name === "prettyNames") this.#renderCards();
        });

        this.#renderSource();
        this.#renderBack();
        void this.#scan();
    }

    async close(options) {
        this.#closed = true;
        this.#scanRequest?.abort();
        void this.#child?.close({ animate: false });
        return super.close(options);
    }

    #watchChild(app) {
        this.#child = app;
        app.addEventListener("close", () => {
            if (this.#child === app) this.#child = null;
        }, { once: true });
    }

    #renderSource() {
        const { source, bucket } = this.#prefs;
        this.#form.querySelector("[data-source]").textContent = [t(`Source.${source}`), bucket].filter(Boolean).join(" · ");
    }

    async #pick(folder) {
        if (!canImportDeck()) return ui.notifications.warn(t("Permissions"));
        const Picker = foundry.applications.apps.FilePicker.implementation;
        const type = folder ? "folder" : "image";
        const previous = this.#child;
        if (previous?.type === type) {
            if (previous.rendered) previous.bringToFront();
            return;
        }
        const { source, bucket } = this.#prefs;
        const path = this.#fields.path.value.trim();
        const current = folder ? "" : this.#fields.backImage.value.trim();
        let picker;
        try {
            picker = new Picker({
                type, current, allowUpload: false,
                callback: (value, app) => {
                    if (this.#closed || this.#busy || this.#child !== app) return;
                    if (!folder) {
                        this.#fields.backImage.value = value;
                        this.#renderBack();
                        return;
                    }
                    const source = app.activeSource;
                    const bucket = app.source.bucket ?? null;
                    Object.assign(this.#prefs, { source, bucket });
                    this.#renderSource();
                    this.#fields.path.value = value === app.target ? pickerPath(value, source) : value;
                    void this.#scan();
                }
            });
            if ((folder || !current) && path && picker.sources[source]) {
                picker.activeSource = source;
                picker.source.target = path.replace(/^\/+|\/+$/g, "");
                if (source === "s3") picker.source.bucket = bucket;
            }
            this.#watchChild(picker);
            if (previous) await previous.close({ animate: false });
            if (this.#closed || this.#child !== picker) return;
            await picker.render({ force: true });
            if (this.#closed || this.#child !== picker) await picker.close({ animate: false });
        } catch (error) {
            if (this.#child === picker) this.#child = null;
            log.warn("cardDeckImport | FilePicker", error);
            if (!this.#closed) ui.notifications.error(t("PickerError"));
        }
    }

    #updateControls() {
        const form = this.#form;
        for (const group of form.querySelectorAll("fieldset")) group.disabled = this.#busy;
        form.querySelector("[type=submit]").disabled = this.#busy || !this.#backReady
            || !this.#images.length || Boolean(this.#result?.failures.length);
    }

    #renderBack() {
        const path = this.#fields.backImage.value.trim();
        const preview = this.#form.querySelector("[data-back-preview]");
        const hint = this.#form.querySelector("[data-back-status]");
        const input = this.#fields.backImage;
        this.#form.dataset.backPath = path;
        this.#backReady = false;
        input.removeAttribute("aria-invalid");
        hint.textContent = "";
        preview.replaceChildren(makeIcon("fa-image"));
        if (path) {
            const image = new Image();
            image.alt = "";
            image.decoding = "async";
            const onLoad = ready => {
                if (this.#closed || !preview.contains(image) || input.value.trim() !== path) return;
                this.#backReady = ready;
                if (!ready) {
                    input.setAttribute("aria-invalid", "true");
                    hint.textContent = t("BackError");
                    preview.replaceChildren(makeIcon("fa-triangle-exclamation"));
                }
                this.#updateControls();
                this.#renderScanStatus();
            };
            image.addEventListener("load", () => onLoad(true), { once: true });
            image.addEventListener("error", () => onLoad(false), { once: true });
            preview.append(image);
            image.src = path;
        }
        this.#renderCards();
    }

    #resetScan() {
        this.#scanRequest?.abort();
        this.#scanRequest = null;
        this.#scanIssue = null;
        this.#result = null;
    }

    async #scan() {
        if (this.#closed || this.#busy) return;
        this.#resetScan();
        const { source, bucket } = this.#prefs;
        const path = this.#fields.path.value.trim();
        const recursive = this.#fields.recursive.checked;
        this.#renderCards();
        if (!path) return;
        if (source === "s3" && !bucket) {
            this.#scanIssue = t("ChooseBucket");
            this.#renderScanStatus();
            return;
        }
        const request = new AbortController();
        this.#scanRequest = request;
        this.#renderScanStatus();
        try {
            const Picker = foundry.applications.apps.FilePicker.implementation;
            const result = await scanMediaFolders({ source, bucket, path, recursive }, {
                browse: (...args) => Picker.browse(...args),
                extensions: Object.keys(CONST.IMAGE_FILE_EXTENSIONS), signal: request.signal,
                onProgress: () => {}
            });
            if (request.signal.aborted) return;
            this.#result = result;
            if (result.failures.length) {
                this.#scanIssue = t("SubfolderError", { path: result.failures[0].path });
                log.warn("cardDeckImport | subfolders", result.failures);
            }
        } catch (error) {
            if (request.signal.aborted) return;
            log.warn("cardDeckImport | scan", error);
            this.#scanIssue = t("ScanError");
        } finally {
            if (this.#scanRequest === request && !request.signal.aborted) {
                this.#scanRequest = null;
                this.#renderCards();
            }
        }
    }

    #defaultName() {
        const result = this.#result;
        const folder = result?.base.at(-1) ?? result?.bucket;
        return (folder && prettyCardName(folder, game.i18n.lang)) || t("DefaultName");
    }

    #renderCards() {
        const { backImage, deckName, prettyNames } = this.#fields;
        const grid = this.#form.querySelector("[data-gallery]");
        const result = this.#result;
        const locale = game.i18n.lang;
        this.#images = deckImages(result?.entries ?? [], backImage.value.trim(), document.baseURI, locale);
        deckName.placeholder = result ? this.#defaultName() : t("NamePlaceholder");
        this.#form.querySelector("[data-example]").hidden = !prettyNames.checked;
        this.#form.querySelector("[data-count]").textContent = result ? this.#images.length : "";
        grid.replaceChildren();
        grid.hidden = !this.#images.length;
        const visible = this.#images.length > PREVIEW_LIMIT ? PREVIEW_LIMIT - 1 : PREVIEW_LIMIT;
        for (const path of this.#images.slice(0, visible)) {
            const tile = document.createElement("li");
            const name = cardName(path, prettyNames.checked, locale);
            const image = new Image();
            image.alt = name;
            image.decoding = "async";
            image.addEventListener("error", () => tile.replaceChildren(makeIcon("fa-image"), name), { once: true });
            image.src = path;
            tile.title = name;
            tile.append(image);
            grid.append(tile);
        }
        if (this.#images.length > visible) {
            const tile = document.createElement("li");
            tile.textContent = `+${this.#images.length - visible}`;
            tile.ariaLabel = t("More", { count: this.#images.length - visible });
            grid.append(tile);
        }

        this.#renderScanStatus();
        this.#updateControls();
    }

    #renderScanStatus() {
        const form = this.#form;
        if (this.#scanIssue) {
            const details = this.#result?.failures.map(({ path, error }) => path + " ? " + (error.message ?? error));
            setToolStatus(form, this.#scanIssue, { state: "error", details });
        } else if (this.#scanRequest) {
            setToolStatus(form, t("Scanning"), { state: "loading" });
        } else if (!this.#images.length) {
            setToolStatus(form, t(this.#result ? "NoImages" : "ChooseFolder"), { state: "empty" });
        } else if (this.#fields.backImage.hasAttribute("aria-invalid")) {
            setToolStatus(form, t("BackError"), { state: "error" });
        } else if (!this.#backReady) {
            const path = this.#fields.backImage.value.trim();
            const loading = path && path === form.dataset.backPath;
            setToolStatus(form, t(loading ? "LoadingBack" : "BrowseBack"), { state: loading ? "loading" : "empty" });
        } else {
            setToolStatus(form, t("Found", { count: this.#images.length }));
        }
    }

    async #create() {
        if (this.#busy || this.#closed || !this.#backReady || !this.#images.length || this.#result?.failures.length) return;
        if (!canImportDeck()) return ui.notifications.warn(t("Permissions"));
        if (writing) return ui.notifications.warn(t("Writing"));

        const fields = this.#fields;
        const prefs = {
            ...this.#prefs, path: fields.path.value.trim(), backImage: fields.backImage.value.trim(),
            folderId: fields.folderId.value, recursive: fields.recursive.checked,
            prettyNames: fields.prettyNames.checked, shuffle: fields.shuffle.checked, openSheet: fields.openSheet.checked
        };
        const name = fields.deckName.value.trim() || this.#defaultName();
        this.#busy = true;
        this.#updateControls();
        try {
            if (this.#child) await this.#child.close({ animate: false });
            if (this.#closed) return;
            if (game.cards.getName(name)) {
                const proceed = await DialogV2.confirm({
                    window: { title: t("DuplicateTitle") },
                    content: `<p>${t("DuplicateMessage", { name: escapeHTML(name) })}</p>`,
                    modal: true,
                    render: (_event, app) => {
                        if (this.#closed) void app.close({ animate: false });
                        else this.#watchChild(app);
                    }
                });
                if (!proceed || this.#closed) return;
            }
            if (writing) return ui.notifications.warn(t("Writing"));
            if (!canImportDeck()) return ui.notifications.warn(t("Permissions"));
            if (prefs.folderId && game.folders.get(prefs.folderId)?.type !== "Cards") {
                fields.folderId.selectedOptions[0]?.remove();
                fields.folderId.value = "";
                setToolStatus(this.#form, t("FolderRemoved"), { state: "warning" });
                return;
            }

            writing = true;
            let deck;
            try {
                setToolStatus(this.#form, t("Writing"), { state: "loading" });
                const data = deckData({ ...prefs, name, images: this.#images }, {
                    locale: game.i18n.lang, density: CONST.SORT_INTEGER_DENSITY, backName: t("Back")
                });
                deck = await CONFIG.Cards.documentClass.create(data, { renderSheet: false });
                if (!deck) throw new Error(t("CreateError"));
                try { await game.user.setFlag(MODULE_ID, FLAG, prefs); }
                catch (error) {
                    log.warn("cardDeckImport | preferences", error);
                    ui.notifications.warn(t("SaveError"));
                }
            } finally {
                writing = false;
            }
            ui.notifications.info(t("Created", { count: deck.cards.size }));
            if (!this.#closed) {
                await this.close();
                if (prefs.openSheet) {
                    try { await deck.sheet.render({ force: true }); }
                    catch (error) {
                        log.warn("cardDeckImport | sheet", error);
                        ui.notifications.warn(t("SheetError"));
                    }
                }
            }
        } catch (error) {
            log.error("cardDeckImport | create", error);
            if (!this.#closed) setToolStatus(this.#form, t("CreateError"), { state: "error" });
            else ui.notifications.error(t("CreateError"));
        } finally {
            this.#busy = false;
            if (!this.#closed) this.#updateControls();
        }
    }
}
