import { setToolStatus } from "../../../utils/tool-status.js";
import { saveEditor } from "../../../utils/editor-save.js";
import { MODULE_ID } from "../../../constants.js";
import { interfaceScale } from "../../../utils/applications.js";
import { spotlightGrants } from "../../../core/spotlight.js";
import { SPOTLIGHT_KEY, GRANTS_KEY, ENABLED_KEY, PRESETS, normalizeGrant } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class SpotlightApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-spotlight", tag: "form", classes: ["lazopt-spotlight"],
        window: { title: `${SPOTLIGHT_KEY}.Name`, icon: "fa-solid fa-lightbulb", resizable: true,
            contentClasses: ["standard-form", "lazopt-form-layout", "lazopt-tool"] },
        position: { width: 780, height: 760 },
        form: { handler: SpotlightApp.#save, closeOnSubmit: false },
        actions: { revokeAll: SpotlightApp.#revokeAll }
    };

    static PARTS = {
        body: { template: `modules/${MODULE_ID}/templates/gm-spotlight.hbs`, scrollable: [""] },
        footer: { template: `modules/${MODULE_ID}/templates/gm-spotlight-footer.hbs` }
    };

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        const scale = interfaceScale();
        config.position.width = Math.min(config.position.width * scale, window.innerWidth - 32);
        config.position.height = Math.min(config.position.height * scale, window.innerHeight - 32);
        return config;
    }

    _canRender(options) {
        return game.user.isGM && game.settings.get(MODULE_ID, ENABLED_KEY) && super._canRender(options);
    }

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const grants = spotlightGrants();
        return Object.assign(context, {
            users: game.users.contents.map(user => {
                const grant = normalizeGrant(grants[user.id]);
                return {
                    id: user.id, name: user.name, isGM: user.isGM, active: user.active,
                    scale: grant?.scale ?? 1,
                    presets: ["", ...Object.keys(PRESETS)].map(id => ({
                        id, label: `${SPOTLIGHT_KEY}.${id ? `Presets.${id}` : "Off"}`,
                        selected: (grant?.preset ?? "") === id
                    })),
                    audiences: ["all", "owner"].map(id => ({
                        id, label: `${SPOTLIGHT_KEY}.Audiences.${id}`,
                        selected: (grant?.audience ?? "all") === id
                    }))
                };
            })
        });
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        const body = this.element.querySelector(".lazopt-form-scroll");
        if (!body.dataset.bound) {
            body.dataset.bound = "1";
            body.addEventListener("input", () => this.#summary());
        }
        this.#summary();
    }

    #summary() {
        const grants = this.#readGrants(Object.fromEntries(new FormData(this.element)));
        const saved = spotlightGrants();
        const count = Object.keys(grants).length;
        const savedCount = Object.keys(saved).length;
        const unchanged = count === savedCount && game.users.contents.every(({ id }) => {
            const before = normalizeGrant(saved[id]);
            const after = grants[id];
            return before?.preset === after?.preset && before?.scale === after?.scale && before?.audience === after?.audience;
        });
        this.element.querySelector('[type="submit"]').disabled = unchanged;
        this.element.querySelector('[data-action="revokeAll"]').disabled = !savedCount;
        const summary = game.i18n.format(`${SPOTLIGHT_KEY}.Summary`, { count, total: game.users.contents.length });
        setToolStatus(this.element, unchanged ? summary + " · " + game.i18n.localize("LAZOPT.ToolForms.Unchanged") : summary);
    }

    #readGrants(values) {
        const grants = {};
        for (const user of game.users) {
            // FormDataExtended.object сохраняет имена полей с точками, не разворачивая их во вложенный объект.
            const prefix = `grants.${user.id}.`;
            const grant = normalizeGrant({
                preset: values[`${prefix}preset`],
                scale: values[`${prefix}scale`],
                audience: values[`${prefix}audience`]
            });
            if (grant) grants[user.id] = grant;
        }
        return grants;
    }

    static async #save(_event, _form, formData) {
        if (!game.user.isGM || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
        const grants = this.#readGrants(formData.object);
        await saveEditor(this, () => game.settings.set(MODULE_ID, GRANTS_KEY, grants), `${SPOTLIGHT_KEY}.Saved`);
    }

    static async #revokeAll() {
        if (!game.user.isGM || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
        await saveEditor(this, () => game.settings.set(MODULE_ID, GRANTS_KEY, {}), `${SPOTLIGHT_KEY}.Saved`);
    }
}
