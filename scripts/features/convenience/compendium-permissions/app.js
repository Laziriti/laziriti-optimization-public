import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { interfaceScale } from "../../../utils/applications.js";
import {
    canConfigureCompendium, compendiumDrop, CompendiumConfigurationChanged, LEVELS, planOwnership, ROLES, saveOwnership, selectCompendiums
} from "./model.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const I18N = "LAZOPT.Features.compendiumPermissions";
const t = key => game.i18n.localize(`${I18N}.UI.${key}`);
const roleLabels = { PLAYER: "USER.RolePlayer", TRUSTED: "USER.RoleTrusted", ASSISTANT: "USER.RoleAssistant" };

export class CompendiumPermissionsApp extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-compendium-permissions",
        classes: ["lazopt-compendium-permissions"],
        window: { title: `${I18N}.Name`, icon: "fa-solid fa-user-lock", resizable: true },
        position: { width: 620, height: 615 },
        actions: { removeSource: CompendiumPermissionsApp.#removeSource }
    };

    static PARTS = {
        body: {
            template: `modules/${MODULE_ID}/templates/compendium-permissions.hbs`,
            scrollable: [".lazopt-form-scroll"]
        }
    };

    #type = "";
    #sources = new Map();
    #changes = {};
    #saving = false;
    #expanded = false;
    #feedback;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        const scale = interfaceScale();
        config.position.width = Math.min(config.position.width * scale, window.innerWidth - 16);
        config.position.height = Math.min(config.position.height * scale, window.innerHeight - 32);
        return config;
    }

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const packs = this.#selectedPacks();
        const typeCounts = new Map();
        for (const pack of game.packs) typeCounts.set(pack.documentName, (typeCounts.get(pack.documentName) ?? 0) + 1);
        const sort = (a, b) => a.label.localeCompare(b.label, game.i18n.lang, { numeric: true });
        const types = Array.from(typeCounts, ([value, count]) => ({
            value,
            selected: this.#type === value,
            label: `${game.i18n.localize(CONFIG[value]?.documentClass?.metadata.label ?? value)} (${count})`
        })).sort(sort);
        const roles = ROLES.map(role => {
            const levels = LEVELS.map(value => ({ value, label: game.i18n.localize(`OWNERSHIP.${value}`) }));
            if (role !== "PLAYER") levels.unshift({ value: "INHERIT", label: game.i18n.localize("COMPENDIUM.OwnershipInheritBelow") });
            levels.unshift({ value: "", label: t("Unchanged") });
            const users = game.users.filter(user => user.role === CONST.USER_ROLES[role])
                .map(user => user.name).sort((a, b) => a.localeCompare(b, game.i18n.lang)).join(", ");
            return {
                role, users, label: game.i18n.localize(roleLabels[role]),
                levels: levels.map(level => ({ ...level, selected: (this.#changes[role] ?? "") === level.value }))
            };
        });
        const rows = packs.map(pack => ({
            id: pack.collection, label: pack.title, allowed: canConfigureCompendium(pack)
        })).sort(sort);
        const writable = rows.filter(row => row.allowed).length;

        return {
            ...context, types, roles, rows, writable, expanded: this.#expanded, saving: this.#saving,
            sources: Array.from(this.#sources, ([key, source]) => ({ ...source, key, folder: source.kind === "folder" }))
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.element.querySelector(".lazopt-compendium-permissions-form");
        const drop = form.querySelector("[data-lazopt-compendium-drop]");
        drop.addEventListener("dragover", event => {
            if (!event.dataTransfer.types.includes("text/plain") || this.#saving) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            drop.classList.add("lazopt-dragover");
        });
        drop.addEventListener("dragleave", event => {
            if (!drop.contains(event.relatedTarget)) drop.classList.remove("lazopt-dragover");
        });
        drop.addEventListener("drop", event => {
            event.preventDefault();
            drop.classList.remove("lazopt-dragover");
            if (this.#saving) return;
            const source = compendiumDrop(foundry.applications.ux.TextEditor.implementation.getDragEventData(event), game.packs);
            if (!source) return ui.notifications.warn(t("InvalidDrop"));
            this.#feedback = null;
            this.#sources.set(`${source.kind}:${source.id}`, source);
            this.refresh();
        });
        form.addEventListener("change", ({ target }) => {
            this.#feedback = null;
            if (target.name === "documentType") {
                this.#type = target.value;
                return this.refresh();
            }
            if (!ROLES.includes(target.name)) return;
            this.#changes[target.name] = target.value;
            this.#updateStatus(form);
        });
        this.#updateStatus(form);
        const details = form.querySelector("[data-selection]");
        details?.addEventListener("toggle", () => { this.#expanded = details.open; });
        form.addEventListener("submit", event => {
            event.preventDefault();
            void this.#apply(form);
        });
    }

    #updateStatus(form) {
        const packs = this.#selectedPacks();
        const plan = planOwnership({}, packs, this.#changes);
        form.querySelector('[type="submit"]').disabled = this.#saving || !plan.changed;
        if (this.#saving) return setToolStatus(form, t("Saving"), { state: "loading" });
        if (this.#feedback) {
            setToolStatus(form, this.#feedback.message, this.#feedback);
            this.#feedback = null;
            return;
        }
        if (plan.changed) {
            setToolStatus(form, game.i18n.format(I18N + ".UI.Pending", plan));
            return;
        }
        const key = !packs.length ? "NeedPacks" : packs.length === plan.skipped ? "ReadOnly"
            : Object.values(this.#changes).some(Boolean) ? "NoChanges" : "NeedRole";
        setToolStatus(form, t(key), { state: "empty" });
    }

    #report(message, state) {
        this.#feedback = { message, state };
        const notify = state === "warning" ? "warn" : state === "error" ? "error" : "info";
        ui.notifications[notify](message);
    }

    refresh() {
        if (this.rendered && !this.#saving) void this.render();
    }

    #selectedPacks() {
        return selectCompendiums(game.packs, this.#type, this.#sources.values());
    }

    static #removeSource(_event, target) {
        this.#feedback = null;
        this.#sources.delete(target.dataset.source);
        this.refresh();
    }

    async #apply(form) {
        if (this.#saving || !game.user.isGM || !game.user.can("SETTINGS_MODIFY")) return;
        this.#saving = true;
        form.querySelector("fieldset").disabled = true;
        this.#updateStatus(form);
        try {
            const plan = await saveOwnership(this.#selectedPacks(), this.#changes);
            if (!plan.changed) return this.#report(t("NoChanges"), "empty");
            const result = game.i18n.format(`${I18N}.UI.Applied`, plan);
            this.#report(result, plan.skipped ? "warning" : "success");
        } catch (error) {
            if (error instanceof CompendiumConfigurationChanged) return this.#report(t("ConcurrentChange"), "warning");
            log.error("compendiumPermissions: ошибка записи прав", error);
            this.#report(t("SaveFailed"), "error");
        } finally {
            this.#saving = false;
            this.refresh();
        }
    }
}
