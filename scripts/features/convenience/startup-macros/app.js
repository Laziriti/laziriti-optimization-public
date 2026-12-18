import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { interfaceScale } from "../../../utils/applications.js";
import { readMacroDrop } from "../macro-sets/model.js";
import { AUDIENCES, ENABLED_KEY, ENTRIES_KEY, macroRevision, PHASES, startupMacroConfig } from "./runtime.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const t = key => game.i18n.localize(`LAZOPT.Features.startupMacros.UI.${key}`);
const optionsFor = (values, current) => values.map(value => ({ value, label: t(value), selected: current === value }));

export class StartupMacrosApp extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-startup-macros",
        classes: ["lazopt-startup-macros"],
        window: { title: "LAZOPT.Features.startupMacros.Name", icon: "fa-solid fa-play", resizable: true },
        position: { width: 590, height: 610 },
        actions: {
            approve: StartupMacrosApp.#approve,
            openMacro: StartupMacrosApp.#openMacro,
            remove: StartupMacrosApp.#remove
        }
    };
    static PARTS = {
        body: { template: `modules/${MODULE_ID}/templates/startup-macros.hbs`, scrollable: [".lazopt-form-scroll"] }
    };

    #saving = false;
    #saveFailed = false;
    #hooks = new Map();

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        const scale = interfaceScale();
        config.position.width = Math.min(config.position.width * scale, window.innerWidth - 16);
        config.position.height = Math.min(config.position.height * scale, window.innerHeight - 32);
        return config;
    }

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const { entries, trusted } = startupMacroConfig();
        const byName = (a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
        const users = game.users.contents.toSorted(byName);
        const added = new Set(entries.map(entry => entry.macroId));
        const available = game.macros.filter(macro => !added.has(macro.id) && macroRevision(macro))
            .sort(byName).map(({ id, name }) => ({ id, name }));
        const rows = entries.map(entry => {
            const macro = game.macros.get(entry.macroId);
            const revision = macroRevision(macro);
            return {
                id: entry.macroId, name: macro?.name || entry.macroId, img: macro?.img, exists: Boolean(macro), revision,
                status: !revision ? t("Unavailable") : revision !== entry.revision ? t("Changed") : null,
                canApprove: Boolean(revision && revision !== entry.revision),
                audiences: optionsFor(AUDIENCES, entry.audience), phases: optionsFor(PHASES, entry.phase),
                selectUsers: entry.audience === "selected",
                users: users.map(user => ({ id: user.id, name: user.name, selected: entry.users.includes(user.id) }))
            };
        });
        return { ...context, trusted, available, rows, saving: this.#saving };
    }

    _onFirstRender(context, options) {
        super._onFirstRender(context, options);
        const refresh = () => {
            if (this.rendered && !this.#saving) void this.render();
        };
        for (const name of ["createMacro", "updateMacro", "deleteMacro", "createUser", "updateUser", "deleteUser"]) {
            this.#hooks.set(name, Hooks.on(name, refresh));
        }
        for (const name of ["createSetting", "updateSetting", "deleteSetting"]) {
            this.#hooks.set(name, Hooks.on(name, setting => {
                if (setting.key === `${MODULE_ID}.${ENTRIES_KEY}`) refresh();
            }));
        }
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.element.querySelector(".lazopt-startup-macros-form");
        if (this.#saving) setToolStatus(form, t("Saving"), { state: "loading" });
        else if (this.#saveFailed) setToolStatus(form, t("SaveFailed"), { state: "error" });
        else setToolStatus(form, t("Auto"));
        const drop = form.querySelector("[data-startup-drop]");
        drop.addEventListener("dragover", event => {
            event.preventDefault();
            if (this.#saving) return;
            event.dataTransfer.dropEffect = "copy";
            drop.classList.add("lazopt-dragover");
        });
        drop.addEventListener("dragleave", event => {
            if (!(event.relatedTarget instanceof Node) || !drop.contains(event.relatedTarget)) {
                drop.classList.remove("lazopt-dragover");
            }
        });
        drop.addEventListener("drop", event => {
            event.preventDefault();
            drop.classList.remove("lazopt-dragover");
            const uuid = readMacroDrop(event.dataTransfer);
            void this.#add(uuid?.startsWith("Macro.") ? uuid.slice(6) : null);
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            const id = form.elements.macro.value;
            if (id) void this.#add(id);
        });
        form.addEventListener("change", ({ target }) => {
            if (target.name === "macro") {
                form.querySelector('[type="submit"]').disabled = !target.value;
                return;
            }
            const id = target.closest("[data-macro-id]")?.dataset.macroId;
            if (!id) return;
            if (target.name === "audience" || target.name === "phase") {
                void this.#update(id, entry => { entry[target.name] = target.value; });
            } else if (target.name === "user") {
                void this.#update(id, entry => {
                    const users = new Set(entry.users);
                    if (target.checked) users.add(target.value);
                    else users.delete(target.value);
                    entry.users = [...users];
                });
            }
        });
    }

    _onClose(options) {
        for (const [name, id] of this.#hooks) Hooks.off(name, id);
        this.#hooks.clear();
        super._onClose(options);
    }

    #add(id) {
        return this.#save(entries => {
            const revision = id && macroRevision(game.macros.get(id));
            if (!revision) return "InvalidDrop";
            if (entries.some(entry => entry.macroId === id)) return "Duplicate";
            entries.push({ macroId: id, revision, audience: "gm", phase: "ready", users: [] });
        });
    }

    #update(id, change) {
        return this.#save(entries => {
            const entry = entries.find(item => item.macroId === id);
            return entry ? change(entry) : "Unavailable";
        });
    }

    static #approve(_event, target) {
        const { macroId } = target.closest("[data-macro-id]").dataset;
        return this.#update(macroId, entry => {
            const revision = macroRevision(game.macros.get(macroId));
            // Подтверждаем именно ту версию, для которой была показана кнопка.
            if (!revision || revision !== target.dataset.revision) return "Changed";
            entry.revision = revision;
        });
    }

    static #openMacro(_event, target) {
        const { macroId } = target.closest("[data-macro-id]").dataset;
        return game.macros.get(macroId)?.sheet.render({ force: true });
    }

    static #remove(_event, target) {
        const { macroId } = target.closest("[data-macro-id]").dataset;
        return this.#save(entries => {
            const index = entries.findIndex(entry => entry.macroId === macroId);
            if (index < 0) return "Unavailable";
            entries.splice(index, 1);
        });
    }

    async #save(change) {
        if (this.#saving || !game.user.isGM || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
        const entries = startupMacroConfig().entries.map(entry => ({ ...entry }));
        const warning = change(entries);
        if (warning) {
            ui.notifications.warn(t(warning));
            if (this.rendered) void this.render();
            return;
        }

        this.#saveFailed = false;
        this.#saving = true;
        setToolStatus(this.element, t("Saving"), { state: "loading" });
        this.element.querySelector("[data-startup-controls]").disabled = true;
        try {
            await game.settings.set(MODULE_ID, ENTRIES_KEY, entries);
        } catch (error) {
            this.#saveFailed = true;
            log.error("Startup macros: failed to save the world list", error);
            ui.notifications.error(t("SaveFailed"));
        } finally {
            this.#saving = false;
            if (this.rendered) void this.render();
        }
    }
}
