import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { setToolStatus } from "../../utils/tool-status.js";
import { escapeHTML } from "../../utils/html.js";

const DAY_MS = 86_400_000;
const BATCH_SIZE = 250;
const BUTTON_CLASS = "lazopt-chat-cleanup";
const I18N = "LAZOPT.Features.chatCleanup";
const label = key => game.i18n.localize(`${I18N}.${key}`);
const format = (key, data) => game.i18n.format(`${I18N}.${key}`, data);

function getTimestamp(message) {
    if (Number.isFinite(message.timestamp)) return message.timestamp;
    if (Number.isFinite(message._stats?.createdTime)) return message._stats.createdTime;
    return null;
}

export function planChatCleanup(messages, { ageEnabled, ageDays, countEnabled, keepCount }, now = Date.now()) {
    const ids = new Set();

    if (ageEnabled) {
        const cutoff = now - ageDays * DAY_MS;
        for (const message of messages) {
            const timestamp = getTimestamp(message);
            if ((timestamp !== null) && (timestamp < cutoff)) ids.add(message.id);
        }
    }

    if (countEnabled && (messages.length > keepCount)) {
        // При равных датах сохраняется порядок коллекции, от старых сообщений к новым.
        const ordered = messages.toSorted((a, b) => (getTimestamp(a) ?? 0) - (getTimestamp(b) ?? 0));
        for (const message of ordered.slice(0, ordered.length - keepCount)) ids.add(message.id);
    }

    return { ids, remaining: messages.length - ids.size };
}

export class ChatCleanup extends Feature {
    static id = "chatCleanup";
    static kind = "convenience";
    static section = "chat";
    static gmOnly = true;
    static icon = "fa-solid fa-filter-circle-xmark";

    static defineSettings() {
        const { BooleanField, NumberField } = foundry.data.fields;
        const toggle = () => ({ type: new BooleanField(), default: false });
        const number = value => ({
            type: new NumberField({ required: true, nullable: false, integer: true, min: 1, initial: value }),
            default: value
        });
        return {
            ageEnabled: toggle(),
            ageDays: number(30),
            countEnabled: toggle(),
            keepCount: number(1000),
            showButton: toggle()
        };
    }

    #dialog = null;
    #applying = false;

    onEnable({ showButton }) {
        if (!showButton) return;

        const button = document.createElement("button");
        button.type = "button";
        button.className = `ui-control icon ${this.constructor.icon} ${BUTTON_CLASS}`;
        button.setAttribute("aria-label", label("Name"));
        button.dataset.tooltip = "";
        this.listen(button, "click", () => { void this.open(); });
        this.onCleanup(() => button.remove());

        const attach = controls => {
            const flush = controls?.querySelector('button[data-action="flush"]');
            if (flush && (flush.nextElementSibling !== button)) flush.after(button);
        };
        this.hook("renderChatInput", (_app, elements) => attach(elements["#chat-controls"]));
        attach(document.getElementById("chat-controls"));
    }

    onDisable() {
        const dialog = this.#dialog;
        this.#dialog = null;
        void dialog?.close({ force: true, animate: false }).catch(error => log.error(this.id, error));
    }

    async open() {
        if (!this.active || this.#applying) return;
        if (this.#dialog) {
            if (this.#dialog.rendered) this.#dialog.bringToFront();
            return;
        }
        if (!this.config.ageEnabled && !this.config.countEnabled) {
            ui.notifications.info(label("NoRules"));
            return;
        }

        const preview = planChatCleanup(game.messages.contents, this.config);
        if (!preview.ids.size) {
            ui.notifications.info(label("NoMatches"));
            return;
        }

        const { ageEnabled, ageDays, countEnabled, keepCount } = this.config;
        const rule = (key, value) => `<div class="lazopt-heading">
            <span>${escapeHTML(label("Settings." + key + ".Name"))}</span>
            <small class="lazopt-badge">${escapeHTML(value)}</small></div>`;
        const dialog = this.#dialog = new foundry.applications.api.DialogV2({
            id: "lazopt-chat-cleanup-review",
            window: { title: label("Name"), icon: this.constructor.icon },
            position: { width: 500 },
            modal: true,
            content: `<section class="lazopt-section">
                <h3 class="lazopt-heading"><i class="fa-solid fa-filter" aria-hidden="true"></i>
                    <span>${escapeHTML(label("Rules"))}</span></h3>
                <div class="lazopt-panel-body">
                    ${ageEnabled ? rule("ageDays", ageDays) : ""}
                    ${countEnabled ? rule("keepCount", keepCount) : ""}
                    ${ageEnabled && countEnabled ? `<p class="hint">${escapeHTML(label("Combined"))}</p>` : ""}
                </div>
            </section>
            <p class="lazopt-callout" data-tone="danger">${escapeHTML(label("Permanent"))}</p>`,
            buttons: [
                { action: "cancel", label: "COMMON.Cancel", icon: "fa-solid fa-xmark", default: true },
                { action: "delete", label: `${I18N}.Delete`, icon: "fa-solid fa-trash",
                    callback: () => this.#apply(dialog, preview) }
            ]
        });
        dialog.addEventListener("render", () => {
            const form = dialog.element.querySelector(".dialog-form");
            form.classList.add("lazopt-form-layout", "lazopt-tool");
            form.querySelector(".dialog-content").classList.add("lazopt-form-scroll");
            const footer = form.querySelector(".form-footer");
            footer.classList.add("lazopt-form-actions");
            footer.insertAdjacentHTML("afterbegin", '<div class="lazopt-form-status"></div>');
            const remove = footer.querySelector('[data-action="delete"]');
            remove.classList.add("lazopt-primary-action");
            remove.dataset.tone = "danger";
            setToolStatus(form, format("Preview", { count: preview.ids.size, remaining: preview.remaining }),
                { state: "warning" });
        });
        dialog.addEventListener("close", () => {
            if (this.#dialog === dialog) this.#dialog = null;
        }, { once: true });

        try {
            return await dialog.render({ force: true });
        } catch (error) {
            if (this.#dialog === dialog) this.#dialog = null;
            log.error(this.id, error);
            ui.notifications.error(label("PreviewFailed"));
        }
    }

    async #apply(dialog, preview) {
        if (!this.active || (this.#dialog !== dialog) || this.#applying) return;

        const current = planChatCleanup(game.messages.contents, this.config);
        const ids = [...current.ids];
        if ((current.remaining !== preview.remaining) || (ids.length !== preview.ids.size)
            || ids.some(id => !preview.ids.has(id))) {
            ui.notifications.warn(label("HistoryChanged"));
            return;
        }

        this.#applying = true;
        let deleted = 0;
        try {
            for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
                if (this.#dialog !== dialog) break;
                if (dialog.element) setToolStatus(dialog.element, format("Deleting", { deleted, count: ids.length }),
                    { state: "loading", done: offset, total: ids.length });
                const batch = await game.messages.documentClass.deleteDocuments(ids.slice(offset, offset + BATCH_SIZE));
                deleted += batch.length;
            }
            if (deleted === ids.length) ui.notifications.info(format("Deleted", { count: deleted }));
            else ui.notifications.warn(format("Incomplete", { deleted, count: ids.length }));
        } catch (error) {
            log.error(this.id, error);
            ui.notifications.error(format("DeleteFailed", { deleted, count: ids.length }));
        } finally {
            this.#applying = false;
        }
    }
}
