import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { escapeHTML } from "../../../utils/html.js";
import { buildCommand } from "./command.js";
import { canBuild, droppedMacros, editableSet, FLAG, IMAGE, MAX_DELAY, parseDelay, readMacroDrop, t } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

export class MacroSetsApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-macro-sets",
        classes: ["lazopt-macro-sets"],
        window: { title: "LAZOPT.Features.macroSets.Name", icon: "fa-solid fa-layer-group", resizable: true },
        position: { width: 660 }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/macro-sets.hbs` } };

    #entries = [];
    #selected = "";
    #source;
    #dirty = false;
    #saving = false;
    #switching = false;
    #pendingDrops = 0;
    #dropQueue = Promise.resolve();
    #lifetime = new AbortController();
    #children = new Set();
    #picker;

    get #form() { return this.element?.querySelector(".lazopt-macro-sets-form"); }
    get #fields() { return this.#form.elements; }
    get #closed() { return this.#lifetime.signal.aborted; }

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width, window.innerWidth - 16);
        return config;
    }

    async _prepareContext(options) {
        return { ...await super._prepareContext(options), maxDelay: MAX_DELAY, canBrowse: game.user.can("FILES_BROWSE") };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        if (this.#closed) return;
        const form = this.#form;
        form.addEventListener("submit", event => {
            event.preventDefault();
            void this.#save();
        });
        form.addEventListener("input", ({ target }) => {
            if (target.name === "savedSet" || target.name === "recursive") return;
            this.#dirty = true;
            if (target.name === "title") this.#updateControls();
            if (target.name === "img") this.#preview();
            if (target.name === "defaultDelay") this.#updateDelayHints();
            if (target.dataset.delay !== undefined) this.#entries[Number(target.dataset.delay)].delayAfter = target.value;
        });
        form.addEventListener("change", ({ target }) => {
            if (target.name === "savedSet") void this.#switchSet(target.value);
            if (target.name === "mode") this.#renderEntries();
        });
        form.addEventListener("click", event => {
            const button = event.target.closest("button[data-macro-set-action]");
            if (!button) return;
            const action = button.dataset.macroSetAction;
            if (action === "pick") void this.#pickImage();
            if (action === "code") void this.#showCode();
            if (action === "copy") void this.#save(true);
            if (["up", "down", "remove"].includes(action)) this.#changeEntry(button);
        });
        this.#bindDrop(form.querySelector("[data-macro-set-drop]"));
        this.#loadSet(this.#selected);
    }

    async close(options) {
        this.#lifetime.abort();
        for (const child of this.#children) void child.close({ animate: false });
        return super.close(options);
    }

    #track(app) {
        if (this.#closed) {
            void app.close({ animate: false });
            return;
        }
        if (this.#children.has(app)) return;
        this.#children.add(app);
        app.addEventListener("close", () => this.#children.delete(app), { once: true });
    }

    #refreshSetOptions() {
        const select = this.#fields.savedSet;
        const sets = game.macros.filter(macro => editableSet(macro))
            .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }));
        const options = sets.map(macro => {
            const option = new Option(macro.name, macro.id);
            option.title = macro.folder?.name ?? "";
            return option;
        });
        select.replaceChildren(new Option(t("NewSet"), ""), ...options);
        select.value = this.#selected;
    }

    #loadSet(id) {
        const macro = game.macros.get(id);
        const config = editableSet(macro);
        this.#selected = config ? id : "";
        this.#source = config ? this.#snapshot(macro) : undefined;
        this.#entries = config?.entries.map(entry => ({ ...entry })) ?? [];
        this.#dirty = false;
        this.#refreshSetOptions();
        const fields = this.#fields;
        fields.title.value = config ? macro.name : t("DefaultName");
        fields.img.value = config ? macro.img : IMAGE;
        fields.mode.value = config?.mode ?? "list";
        fields.view.value = config?.compact ? "compact" : "full";
        fields.defaultDelay.value = config?.defaultDelay ?? 0;
        fields.stopOnError.checked = config?.stopOnError ?? true;
        this.#preview();
        this.#renderEntries();
    }

    async #switchSet(id) {
        if (this.#switching || this.#saving || this.#pendingDrops || id === this.#selected) return;
        this.#switching = true;
        this.#updateControls();
        try {
            const agreed = !this.#dirty || await DialogV2.confirm({
                window: { title: t("DiscardTitle") },
                content: `<p>${escapeHTML(t("DiscardQuestion"))}</p>`,
                modal: true,
                render: (_event, dialog) => this.#track(dialog)
            });
            if (this.#closed) return;
            if (agreed && (!id || editableSet(game.macros.get(id)))) {
                void this.#picker?.close({ animate: false });
                this.#loadSet(id);
            } else this.#refreshSetOptions();
        } finally {
            this.#switching = false;
            if (!this.#closed) this.#updateControls();
        }
    }

    #preview() {
        const img = this.#form.querySelector("[data-macro-set-preview]");
        img.onerror = () => { if (img.getAttribute("src") !== IMAGE) img.src = IMAGE; };
        img.src = this.#fields.img.value.trim() || IMAGE;
    }

    async #pickImage() {
        if (this.#picker || !game.user.can("FILES_BROWSE") || this.#saving || this.#switching) return;
        const Picker = foundry.applications.apps.FilePicker.implementation;
        const selected = this.#selected;
        let picker;
        try {
            picker = new Picker({
                type: "image",
                current: this.#fields.img.value.trim() || IMAGE,
                callback: path => {
                    if (this.#closed || this.#saving || this.#switching || this.#selected !== selected) return;
                    this.#fields.img.value = path;
                    this.#dirty = true;
                    this.#preview();
                }
            });
            this.#picker = picker;
            this.#track(picker);
            picker.addEventListener("close", () => { if (this.#picker === picker) this.#picker = null; }, { once: true });
            await picker.browse();
            if (this.#closed || this.#picker !== picker) await picker.close({ animate: false });
        } catch (error) {
            if (this.#picker === picker) this.#picker = null;
            this.#report("PickerError", error);
        }
    }

    #updateDelayHints() {
        for (const input of this.#form.querySelectorAll("[data-delay]")) input.placeholder = this.#fields.defaultDelay.value || "0";
    }

    #updateControls() {
        const { savedSet, details } = this.#fields;
        const busy = this.#saving || this.#switching;
        const count = this.#entries.length;
        const missing = !count ? "EmptySet" : !this.#fields.title.value.trim() ? "TitleRequired" : null;
        const blockWrite = busy || Boolean(this.#pendingDrops) || Boolean(missing);
        savedSet.disabled = busy || Boolean(this.#pendingDrops);
        details.disabled = busy;
        this.#form.querySelector("[data-macro-set-save]").disabled = blockWrite;
        this.#form.querySelector('[data-macro-set-action="code"]').disabled = blockWrite;
        const copy = this.#form.querySelector('[data-macro-set-action="copy"]');
        copy.hidden = !this.#selected;
        copy.disabled = blockWrite;
        this.#form.querySelector("[data-macro-set-save] span").textContent = t(this.#selected ? "Save" : "Create");
        this.#form.querySelector("[data-macro-set-count]").textContent = count;
        if (this.#saving) setToolStatus(this.#form, t("Saving"), { state: "loading" });
        else if (this.#pendingDrops) setToolStatus(this.#form, t("Reading", { count }), { state: "loading" });
        else if (missing) setToolStatus(this.#form, t(missing), { state: "empty" });
        else setToolStatus(this.#form, t("Count", { count }));
    }

    #renderEntries() {
        const form = this.#form;
        const sequence = this.#fields.mode.value === "sequence";
        form.querySelector("[data-macro-set-list-options]").hidden = sequence;
        form.querySelector("[data-macro-set-sequence-options]").hidden = !sequence;
        form.querySelector("[data-macro-set-empty]").hidden = Boolean(this.#entries.length);
        const list = form.querySelector("[data-macro-set-entries]");
        list.hidden = !this.#entries.length;
        const template = form.querySelector("template");
        const rows = this.#entries.map((entry, index) => {
            const row = template.content.firstElementChild.cloneNode(true);
            row.dataset.index = index;
            const name = row.querySelector("[data-macro-set-name]");
            name.textContent = entry.name;
            name.title = entry.uuid;
            for (const button of row.querySelectorAll("button")) {
                button.setAttribute("aria-label", `${button.title} — ${entry.name}`);
            }
            const image = row.querySelector("img");
            image.onerror = () => { if (image.getAttribute("src") !== IMAGE) image.src = IMAGE; };
            image.src = entry.img || IMAGE;
            const delay = row.querySelector("input");
            delay.dataset.delay = index;
            delay.value = entry.delayAfter ?? "";
            delay.closest("label").hidden = !sequence || index === this.#entries.length - 1;
            row.querySelector('[data-macro-set-action="up"]').disabled = index === 0;
            row.querySelector('[data-macro-set-action="down"]').disabled = index === this.#entries.length - 1;
            return row;
        });
        list.replaceChildren(...rows);
        this.#updateDelayHints();
        this.#updateControls();
    }

    #changeEntry(button) {
        const index = Number(button.closest("[data-index]").dataset.index);
        const action = button.dataset.macroSetAction;
        const next = action === "up" ? index - 1 : index + 1;
        if (action === "remove") this.#entries.splice(index, 1);
        else [this.#entries[index], this.#entries[next]] = [this.#entries[next], this.#entries[index]];
        this.#dirty = true;
        this.#renderEntries();
        const focusIndex = Math.min(action === "remove" ? index : next, this.#entries.length - 1);
        const row = this.#form.querySelector(`[data-index="${focusIndex}"]`);
        const sameAction = row?.querySelector(`[data-macro-set-action="${action}"]:enabled`);
        (sameAction ?? row?.querySelector('[data-macro-set-action="remove"]'))?.focus();
    }

    #bindDrop(zone) {
        const activate = event => {
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) event.dataTransfer.dropEffect = this.#saving || this.#switching ? "none" : "copy";
            if (!this.#saving && !this.#switching) zone.classList.add("lazopt-dragover");
        };
        zone.addEventListener("dragenter", activate);
        zone.addEventListener("dragover", activate);
        zone.addEventListener("dragleave", event => {
            if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget)) {
                zone.classList.remove("lazopt-dragover");
            }
        });
        zone.addEventListener("drop", event => {
            event.preventDefault();
            event.stopPropagation();
            zone.classList.remove("lazopt-dragover");
            if (this.#saving || this.#switching) return;
            const uuid = readMacroDrop(event.dataTransfer);
            if (!uuid) return ui.notifications.warn(t("DropInvalid"));
            const recursive = this.#fields.recursive.checked;
            this.#pendingDrops++;
            this.#updateControls();
            // Очередь сохраняет порядок жестов, даже если папка компендиума читается дольше одиночного макроса.
            this.#dropQueue = this.#dropQueue.then(() => this.#addDrop(uuid, recursive));
        });
    }

    async #addDrop(uuid, recursive) {
        try {
            const signal = this.#lifetime.signal;
            signal.throwIfAborted();
            const { macros, unavailable } = await droppedMacros(uuid, recursive, signal);
            signal.throwIfAborted();
            const known = new Set(this.#entries.map(entry => entry.uuid));
            const self = this.#selected ? game.macros.get(this.#selected)?.uuid : undefined;
            let added = 0;
            for (const macro of macros) {
                if (macro.uuid === self || known.has(macro.uuid)) continue;
                known.add(macro.uuid);
                this.#entries.push({ uuid: macro.uuid, name: macro.name, img: macro.img, delayAfter: null });
                added++;
            }
            if (added) this.#dirty = true;
            if (unavailable) ui.notifications.warn(t("DropUnavailable", { count: unavailable }));
            if (!macros.length) ui.notifications.warn(t("DropEmpty"));
            else if (added < macros.length) ui.notifications.info(t("DropResult", { added, skipped: macros.length - added }));
        } catch (error) {
            if (!this.#closed) {
                log.warn("macroSets", error);
                ui.notifications.warn(error.message === t("DropInvalid") ? error.message : t("DropError"));
            }
        } finally {
            this.#pendingDrops--;
            if (!this.#closed) this.#renderEntries();
        }
    }

    #draft() {
        if (this.#closed || this.#saving || this.#switching || this.#pendingDrops) return null;
        const fields = this.#fields;
        const title = fields.title.value.trim();
        try {
            if (!title) throw new Error(t("TitleRequired"));
            if (!this.#entries.length) throw new Error(t("EmptySet"));
            const mode = fields.mode.value;
            const sequence = mode === "sequence";
            const defaultDelay = sequence ? parseDelay(fields.defaultDelay.value, t("DefaultDelay")) : 0;
            const entries = this.#entries.map((entry, index) => ({
                ...entry,
                delayAfter: sequence && index < this.#entries.length - 1 && String(entry.delayAfter ?? "").trim()
                    ? parseDelay(entry.delayAfter, entry.name) : null
            }));
            return {
                title, img: fields.img.value.trim() || IMAGE,
                config: { version: 1, mode, compact: fields.view.value === "compact", defaultDelay,
                    stopOnError: fields.stopOnError.checked, entries }
            };
        } catch (error) {
            ui.notifications.warn(error.message);
            return null;
        }
    }

    #snapshot(macro) {
        return JSON.stringify([macro.name, macro.img, macro.command, editableSet(macro)]);
    }

    async #save(copy = false) {
        const draft = this.#draft();
        if (!draft || !canBuild()) return;
        const macro = copy ? null : game.macros.get(this.#selected);
        if (!copy && this.#selected && (!editableSet(macro) || this.#snapshot(macro) !== this.#source)) {
            ui.notifications.warn(t("SetChanged"));
            return;
        }
        this.#saving = true;
        this.#updateControls();
        try {
            const name = copy ? t("CopyName", { name: draft.title }) : draft.title;
            const command = buildCommand({ ...draft.config, title: name }, macro?.uuid);
            const data = { name, img: draft.img, command };
            const updated = macro ? await macro.update({ ...data, [`flags.${MODULE_ID}.${FLAG}`]: draft.config })
                : await CONFIG.Macro.documentClass.create({
                    ...data, type: "script", scope: "global",
                    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE, [game.user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
                    flags: { [MODULE_ID]: { [FLAG]: draft.config } }
                });
            if (!updated) throw new Error("Macro write returned no document");
            if (!this.#closed) {
                this.#loadSet(updated.id);
                ui.notifications.info(t(macro ? "Saved" : "Created", { name: updated.name }));
            }
        } catch (error) {
            this.#report("SaveError", error);
        } finally {
            this.#saving = false;
            if (!this.#closed) this.#updateControls();
        }
    }

    async #showCode() {
        const draft = this.#draft();
        if (!draft) return;
        try {
            const command = buildCommand({ ...draft.config, title: draft.title });
            const content = document.createElement("div");
            content.innerHTML = `<div class="lazopt-macro-sets-code">
                <p>${escapeHTML(t("CodeHint"))}</p>
                <textarea readonly spellcheck="false" wrap="off" aria-label="${escapeHTML(t("CodeTitle"))}"></textarea>
                <button type="button"><i class="fa-solid fa-copy" aria-hidden="true"></i> ${escapeHTML(t("CopyCode"))}</button>
            </div>`;
            const dialog = new DialogV2({
                window: { title: t("CodeTitle"), icon: "fa-solid fa-code", resizable: true },
                position: { width: Math.min(780, window.innerWidth - 16) },
                content,
                buttons: [{ action: "close", label: t("Close") }]
            });
            dialog.addEventListener("render", () => {
                const root = dialog.element.querySelector(".lazopt-macro-sets-code");
                const textarea = root.querySelector("textarea");
                textarea.value = command;
                root.querySelector("button").addEventListener("click", async () => {
                    try {
                        await game.clipboard.copyPlainText(command);
                        if (!this.#closed) ui.notifications.info(t("CodeCopied"));
                    } catch {
                        textarea.focus();
                        textarea.select();
                        if (!this.#closed) ui.notifications.warn(t("CodeSelect"));
                    }
                });
            });
            this.#track(dialog);
            await dialog.render({ force: true });
            if (this.#closed) await dialog.close({ animate: false });
        } catch (error) {
            this.#report("CodeError", error);
        }
    }

    #report(key, error) {
        log.error("macroSets", error);
        if (!this.#closed) ui.notifications.error(t(key));
    }
}
