import { MODULE_ID } from "../../../constants.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { log } from "../../../core/logger.js";
import { interfaceScale } from "../../../utils/applications.js";
import { confirmContent, copyDialog, macroDialog, userLabel } from "./dialogs.js";
import {
    I18N, PAGES, PERMISSIONS, assignSlot, clearSlots, copySource, copyTo, grantPermissions,
    needsPermission, slotLabel, slotNumbers, snapshot, t, transferSlot
} from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;
const SLOT = ".lazopt-hm-slot";
const DRAG_TYPE = "application/x-lazopt-hotbar-slot";

export class HotbarManagerApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-hotbar-manager",
        classes: ["lazopt-hm"],
        window: { title: `${I18N}.Name`, icon: "fa-solid fa-table-cells", resizable: true },
        position: { width: 780, height: "auto" },
        actions: {
            page: HotbarManagerApp.#onAction,
            pickMacro: HotbarManagerApp.#onAction,
            clearSlot: HotbarManagerApp.#onAction,
            clearPage: HotbarManagerApp.#onAction,
            copyPage: HotbarManagerApp.#onAction,
            copyAll: HotbarManagerApp.#onAction,
            syncPermissions: HotbarManagerApp.#onAction,
            removeBroken: HotbarManagerApp.#onAction
        }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/hotbar-manager.hbs` } };

    #userId = game.user.id;
    #page = ui.hotbar?.page ?? 1;
    #level = "LIMITED";
    #maintenanceOpen = false;
    #root = null;
    #frame = null;
    #busy = false;
    #error = null;
    #task = null;
    #dialog = null;
    #dispose = new AbortController();
    #drag = null;
    #hoverPage = null;
    #pageTimer = null;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 24);
        return config;
    }

    async _prepareContext(options) {
        return {
            ...await super._prepareContext(options),
            pages: PAGES,
            slots: slotNumbers(1).map(slotLabel),
            permissions: PERMISSIONS.map(id => ({ id, selected: id === this.#level, label: t(`Levels.${id}`) }))
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const root = this.element.querySelector(".lazopt-hm-body");
        if (root !== this.#root) {
            this.#root = root;
            const details = root.querySelector("details.lazopt-section");
            details.open = this.#maintenanceOpen;
            details.addEventListener("toggle", () => { this.#maintenanceOpen = details.open; });
            root.addEventListener("change", this.#onChange);
            root.addEventListener("keydown", this.#onKeyDown);
            root.addEventListener("contextmenu", this.#onContextMenu);
            root.addEventListener("dragstart", this.#onDragStart);
            root.addEventListener("dragover", this.#onDragOver);
            root.addEventListener("dragleave", this.#onDragLeave);
            root.addEventListener("drop", this.#onDrop);
            root.addEventListener("dragend", () => this.#endDrag());
        }
        this.#sync();
    }

    async _preClose(options) {
        await this.#dialog?.close({ animate: false });
        this.#endDrag();
        cancelAnimationFrame(this.#frame);
        this.#frame = null;
        this.#root = null;
        return super._preClose(options);
    }

    async dispose() {
        this.#dispose.abort();
        await this.close({ animate: false });
        await this.#task;
    }

    refresh() {
        if (!this.#root || this.#frame !== null) return;
        this.#frame = requestAnimationFrame(() => {
            this.#frame = null;
            this.#sync();
        });
    }

    get #user() { return game.users.get(this.#userId) ?? game.user; }

    #users() {
        return [...game.users.contents].sort((a, b) => Number(b.id === game.user.id) - Number(a.id === game.user.id)
            || Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, game.i18n.lang));
    }

    #sync() {
        const root = this.#root;
        if (!root) return;
        const user = this.#user;
        if (this.#userId !== user.id) {
            this.#endDrag();
            this.#error = null;
            this.#userId = user.id;
            this.#page = ui.hotbar?.page ?? 1;
        }
        const users = this.#users();
        const select = root.querySelector("#lazopt-hm-user");
        const options = users.map(item => [userLabel(item), item.id]);
        const signature = JSON.stringify(options);
        if (select.dataset.signature !== signature) {
            select.replaceChildren(...options.map(([name, id]) => new Option(name, id)));
            select.dataset.signature = signature;
        }
        select.value = user.id;

        const counts = PAGES.map(page => slotNumbers(page).filter(slot => user.hotbar[slot]).length);
        for (const button of root.querySelectorAll("[data-page]")) {
            const page = Number(button.dataset.page);
            const count = counts[page - 1];
            const title = t("PageUsage", { page, count });
            button.setAttribute("aria-pressed", String(page === this.#page));
            button.setAttribute("aria-label", title);
            button.title = title;
            button.querySelector("small").textContent = count;
        }

        const count = counts[this.#page - 1];
        const slots = slotNumbers(this.#page);
        root.querySelector("[data-occupied]").textContent = count + "/" + slots.length;
        if (this.#error) setToolStatus(root, this.#error, { state: "error" });
        else if (this.#busy && !this.#dialog) setToolStatus(root, t("Working"), { state: "loading" });
        else setToolStatus(root, t("PageUsage", { page: this.#page, count }) + ". " + t("Autosave"));
        root.querySelectorAll(SLOT).forEach((element, index) => this.#syncSlot(element, user, slots[index]));
        const ids = Object.values(user.hotbar);
        const macros = ids.map(id => game.macros.get(id));
        const broken = macros.filter(macro => !macro).length;
        const level = this.#level;
        const enabled = {
            clearPage: count > 0,
            copyPage: count > 0,
            copyAll: ids.length > 0 && users.length > 1,
            syncPermissions: level !== "none" && macros.some(macro => macro && needsPermission(macro, user, level)),
            removeBroken: broken > 0
        };
        for (const [action, available] of Object.entries(enabled)) {
            const button = root.querySelector(`[data-action="${action}"]`);
            button.disabled = !available;
            button.setAttribute("aria-disabled", String(!available || this.#busy));
        }
        root.querySelector('[data-action="removeBroken"] span').textContent = t("RemoveBroken", { count: broken });
    }

    #syncSlot(element, user, slot) {
        const id = user.hotbar[slot];
        const macro = game.macros.get(id);
        const broken = Boolean(id && !macro);
        const warning = Boolean(macro && needsPermission(macro, user, this.#level));
        const name = macro?.name ?? t(broken ? "Broken" : "Empty");
        const title = t("SlotText", { slot: slotLabel(slot), name });
        const signature = JSON.stringify([slot, id, name, macro?.img, warning, this.#level]);
        if (element.dataset.signature === signature) return;
        element.dataset.signature = signature;
        element.dataset.slot = slot;
        element.dataset.macroId = id ?? "";
        element.dataset.state = macro ? "filled" : broken ? "broken" : "empty";
        const button = element.querySelector(".lazopt-hm-slot-main");
        button.draggable = Boolean(id);
        const description = [title];
        if (broken) description.push(id);
        if (warning) description.push(t("PermissionWarning", { level: t(`Levels.${this.#level === "none" ? "LIMITED" : this.#level}`) }));
        button.setAttribute("aria-label", description.join(". "));
        button.title = description.join(". ");
        const image = button.querySelector("img");
        image.hidden = !macro;
        if (macro) image.setAttribute("src", macro.img);
        const icon = button.querySelector(".lazopt-hm-slot-icon");
        icon.hidden = Boolean(macro);
        icon.classList.toggle("fa-plus", !broken);
        icon.classList.toggle("fa-link-slash", broken);
        button.querySelector(".lazopt-hm-slot-name").textContent = name;
        button.querySelector(".lazopt-hm-warning").hidden = !warning;
        const remove = element.querySelector(".lazopt-hm-remove");
        if (!id && remove === element.ownerDocument.activeElement) button.focus({ preventScroll: true });
        remove.hidden = !id;
        remove.title = t("RemoveSlot", { slot: slotLabel(slot) });
        remove.setAttribute("aria-label", remove.title);
    }

    #onChange = event => {
        this.#error = null;
        if (event.target.id === "lazopt-hm-user") {
            this.#endDrag();
            this.#userId = event.target.value;
            this.#page = this.#userId === game.user.id ? ui.hotbar?.page ?? 1 : 1;
        } else if (event.target.name === "permission") {
            this.#level = event.target.value;
        }
        this.#sync();
    };

    #setPage(page) {
        this.#error = null;
        this.#page = page;
        this.#sync();
    }

    static #onAction(_event, target) {
        const { action, page } = target.dataset;
        if (action === "page") return this.#setPage(Number(page));
        return this.#action(action, target.closest(SLOT));
    }

    #onKeyDown = event => {
        if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
        const page = event.target.closest("[data-page]");
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (page && step) {
            event.preventDefault();
            event.stopPropagation();
            const index = (PAGES.indexOf(Number(page.dataset.page)) + step + PAGES.length) % PAGES.length;
            this.#setPage(PAGES[index]);
            this.#root.querySelector(`[data-page="${PAGES[index]}"]`).focus();
            return;
        }
        const slot = event.target.closest(SLOT);
        if (slot?.dataset.macroId && ["Delete", "Backspace"].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            void this.#action("clearSlot", slot);
        }
    };

    #onContextMenu = event => {
        const slot = event.target.closest(SLOT);
        if (!slot?.dataset.macroId) return;
        event.preventDefault();
        event.stopPropagation();
        void this.#action("clearSlot", slot);
    };

    #run(operation) {
        if (this.#busy || this.#dispose.signal.aborted) return;
        this.#error = null;
        this.#busy = true;
        const signal = this.#dispose.signal;
        this.#task = Promise.resolve().then(() => {
            signal.throwIfAborted();
            const task = operation(signal);
            this.#sync();
            return task;
        }).catch(error => {
            if (signal.aborted) return;
            log.error("hotbarManager", error);
            this.#error = t("Error", { message: error.message });
            ui.notifications.error(this.#error);
        }).finally(() => {
            this.#busy = false;
            this.#task = null;
            this.#sync();
        });
        return this.#task;
    }

    async #ask({ window, html, apply, read = () => true, bind }) {
        const ownerDocument = this.element.ownerDocument;
        const focused = ownerDocument.activeElement;
        const content = ownerDocument.createElement("div");
        // DialogV2 принимает только div без атрибутов и переносит его содержимое.
        content.innerHTML = '<div class="lazopt-form-layout lazopt-tool">' + html + '</div>';
        let result = null;
        const dialog = new DialogV2({
            classes: ["lazopt-hm-dialog"], window, modal: true, content,
            position: { width: Math.min(480 * interfaceScale(), ownerDocument.defaultView.innerWidth - 24) },
            buttons: [
                { action: "cancel", type: "button", label: t("Cancel"), default: !bind },
                { action: "apply", label: t(apply), default: Boolean(bind), callback: (_event, button) => read(button.form) }
            ],
            submit: value => { if (value !== "cancel" && value !== "apply") result = value; }
        });
        this.#dialog = dialog;
        try {
            if (bind) dialog.addEventListener("render", () => bind(dialog), { once: true });
            const closed = new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
            await dialog.render({ force: true, window: { windowId: this.window.windowId } });
            if (!dialog.rendered) return null;
            await closed;
            return result;
        } finally {
            this.#dialog = null;
            this.#sync();
            if (this.#root?.contains(focused)) focused.focus({ preventScroll: true });
        }
    }

    #confirm(title, message, data, apply) {
        return this.#ask({ window: { title: t(title) }, html: confirmContent(message, data), apply });
    }

    #action(action, element) {
        const user = game.users.get(this.#userId);
        if (!user) return this.#sync();
        const { id, name } = user;
        const page = this.#page;
        const level = this.#level;
        const slot = Number(element?.dataset.slot);
        const previous = element?.dataset.macroId || null;
        return this.#run(async signal => {
            switch (action) {
                case "pickMacro": {
                    if (!game.macros.size) return ui.notifications.warn(t("NoMacros"));
                    const macro = await this.#ask(macroDialog(game.macros.contents, slot, page, previous));
                    if (macro) await assignSlot(id, slot, previous, macro, level, signal);
                    break;
                }
                case "clearSlot":
                    if (previous) await clearSlots(id, { [slot]: previous }, signal);
                    break;
                case "clearPage": {
                    const expected = snapshot(user, page);
                    if (await this.#confirm("ClearPage", "ClearHelp", { page, name }, "Clear")) {
                        await clearSlots(id, expected, signal);
                    }
                    break;
                }
                case "copyPage":
                case "copyAll":
                    await this.#copy(user, action === "copyPage" ? page : null, level, signal);
                    break;
                case "syncPermissions": {
                    if (!await this.#confirm("SyncPermissions", "SyncHelp", { name, level: t(`Levels.${level}`) }, "Grant")) break;
                    const current = game.users.get(id);
                    if (!current) throw new Error(t("MissingUser"));
                    const count = await grantPermissions(current, Object.values(current.hotbar), level, signal);
                    if (!signal.aborted) ui.notifications.info(t("Synced", { count }));
                    break;
                }
                case "removeBroken": {
                    const broken = Object.fromEntries(Object.entries(user.hotbar).filter(([, macroId]) => !game.macros.has(macroId)));
                    await clearSlots(id, broken, signal);
                    break;
                }
            }
        });
    }

    async #copy(user, page, level, signal) {
        const targets = await this.#ask(copyDialog(this.#users(), user, page));
        if (!targets?.length) return;
        signal.throwIfAborted();
        const { ids, broken } = copySource(user.id, page);
        let count = 0;
        const failed = [];
        for (const target of targets) {
            signal.throwIfAborted();
            const name = game.users.get(target.id)?.name ?? target.id;
            try {
                await copyTo(target.id, target.page, ids, level, signal);
                count++;
            } catch (error) {
                signal.throwIfAborted();
                log.error("hotbarManager: copy", target, error);
                failed.push(t("CopyFailure", { name, message: error.message }));
            }
        }
        if (signal.aborted) return;
        if (count) ui.notifications.info(t("Copied", { count }));
        if (failed.length) ui.notifications.warn(failed.join("\n"));
        if (broken && count) ui.notifications.warn(t("SkippedBroken", { count: broken }));
    }

    #onDragStart = event => {
        const slot = event.target.closest(SLOT);
        if (!slot?.dataset.macroId || this.#busy || !event.dataTransfer) {
            if (slot) event.preventDefault();
            return;
        }
        this.#drag = { userId: this.#userId, slot: Number(slot.dataset.slot), id: slot.dataset.macroId };
        event.dataTransfer.setData(DRAG_TYPE, this.#drag.id);
        event.dataTransfer.effectAllowed = "copyMove";
    };

    #onDragOver = event => {
        if (this.#busy || !event.dataTransfer) return;
        const page = Number(event.target.closest("[data-page]")?.dataset.page);
        if (this.#drag && page && page !== this.#page) {
            if (page !== this.#hoverPage) {
                this.#stopPageHover();
                this.#hoverPage = page;
                this.#pageTimer = setTimeout(() => this.#setPage(page), 380);
            }
            return;
        }
        this.#stopPageHover();
        const slot = event.target.closest(SLOT);
        const supported = event.dataTransfer.types.some(type => [DRAG_TYPE, "text/plain", "application/json"].includes(type));
        if (!slot || !supported) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = this.#drag && !event.ctrlKey && !event.metaKey ? "move" : "copy";
        this.#root.querySelector(".lazopt-hm-drop")?.classList.remove("lazopt-hm-drop");
        slot.classList.add("lazopt-hm-drop");
    };

    #onDragLeave = event => {
        const slot = event.target.closest(SLOT);
        if (slot && !slot.contains(event.relatedTarget)) slot.classList.remove("lazopt-hm-drop");
        const page = event.target.closest("[data-page]");
        if (page && !page.contains(event.relatedTarget)) this.#stopPageHover();
    };

    #stopPageHover() {
        clearTimeout(this.#pageTimer);
        this.#hoverPage = null;
    }

    #endDrag() {
        this.#stopPageHover();
        this.#drag = null;
        this.#root?.querySelector(".lazopt-hm-drop")?.classList.remove("lazopt-hm-drop");
    }

    #onDrop = event => {
        const element = event.target.closest(SLOT);
        if (!element || !event.dataTransfer) return;
        event.preventDefault();
        event.stopPropagation();
        const source = event.dataTransfer.types.includes(DRAG_TYPE) ? this.#drag : null;
        this.#endDrag();
        if (this.#busy) return;
        const userId = this.#userId;
        const target = { slot: Number(element.dataset.slot), id: element.dataset.macroId || null };
        const level = this.#level;
        if (source?.userId === userId) {
            const copy = event.ctrlKey || event.metaKey;
            return this.#run(signal => transferSlot(userId, source, target, copy, level, signal));
        }
        const transfer = event.dataTransfer;
        let data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
        const json = transfer.getData("application/json");
        if (!data?.type && json) {
            try { data = JSON.parse(json); } catch { /* Некорректные данные перетаскивания. */ }
        }
        let uuid = data?.type === "Macro" ? data.uuid ?? data.documentUuid : null;
        const text = transfer.getData("text/plain");
        if (!uuid && text.startsWith("Macro.")) uuid = text;
        const match = /^Macro\.([a-zA-Z0-9]{16})$/.exec(uuid ?? "");
        if (!match && typeof uuid === "string" && uuid.startsWith("Compendium.")) return ui.notifications.warn(t("ImportMacro"));
        const id = match?.[1] ?? (!uuid && data?.type === "Macro" ? data.id : null);
        if (!id) return ui.notifications.warn(t("WorldMacroOnly"));
        return this.#run(signal => assignSlot(userId, target.slot, target.id, id, level, signal));
    };
}
