import { setToolStatus } from "../../../utils/tool-status.js";
import { saveEditor } from "../../../utils/editor-save.js";
import { MODULE_ID } from "../../../constants.js";
import { interfaceScale } from "../../../utils/applications.js";
import { ENABLED_KEY, MODIFIERS_KEY, SHORTCUTS_I18N as I18N, prepareModifiers,
    DEFAULT_COLOR, modifierColor, styleModifier } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class RollShortcutsApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-roll-shortcuts-config", tag: "form", classes: ["lazopt-roll-shortcuts-config"],
        window: { title: `${I18N}.Name`, icon: "fa-solid fa-plus-minus", resizable: true,
            contentClasses: ["standard-form", "lazopt-form-layout", "lazopt-tool"] },
        position: { width: 620, height: 480 },
        form: { handler: RollShortcutsApp.#save, closeOnSubmit: false },
        actions: { add: RollShortcutsApp.#add, remove: RollShortcutsApp.#remove }
    };

    static PARTS = {
        body: { template: `modules/${MODULE_ID}/templates/roll-shortcuts.hbs`, scrollable: [""] },
        footer: { template: `modules/${MODULE_ID}/templates/roll-shortcuts-footer.hbs` }
    };

    #rows = null;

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
        this.#rows ??= game.settings.get(MODULE_ID, MODIFIERS_KEY).map(row => ({ ...row, color: modifierColor(row.color) }));
        return Object.assign(context, { rows: this.#rows });
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        const body = this.element.querySelector(".lazopt-modifier-body");
        if (!body.dataset.previewBound) {
            body.dataset.previewBound = "1";
            body.addEventListener("input", () => this.#preview());
        }
        this.#preview();
    }

    #preview() {
        const preview = this.element.querySelector(".lazopt-modifier-preview");
        const doc = preview.ownerDocument;
        const rows = this.#readRows();
        const chips = rows.filter(row => row.name.trim()).map(row => {
            const chip = doc.createElement("span");
            chip.className = "lazopt-modifier-chip";
            chip.textContent = row.name.trim();
            chip.title = row.formula;
            styleModifier(chip, row.color);
            return chip;
        });
        preview.replaceChildren(...chips);
        this.element.querySelector(".lazopt-badge").textContent = chips.length;
        const result = prepareModifiers(rows, formula => Roll.validate(formula));
        const save = this.element.querySelector('[type="submit"]');
        if (result.invalidRow) {
            save.disabled = true;
            setToolStatus(this.element, game.i18n.format(`${I18N}.InvalidRow`, { row: result.invalidRow }), { state: "warning" });
            return;
        }
        const saved = game.settings.get(MODULE_ID, MODIFIERS_KEY);
        save.disabled = saved.length === result.modifiers.length && saved.every((row, i) => {
            const next = result.modifiers[i];
            return row.name === next.name && row.formula === next.formula && modifierColor(row.color) === next.color;
        });
        setToolStatus(this.element, save.disabled ? game.i18n.localize("LAZOPT.ToolForms.Unchanged")
            : game.i18n.format(`${I18N}.Summary`, { count: result.modifiers.length }));
    }

    #readRows() {
        return Array.from(this.element.querySelectorAll(".lazopt-modifier-row"), row => ({
            name: row.querySelector('[data-field="name"]').value,
            formula: row.querySelector('[data-field="formula"]').value,
            color: row.querySelector('[data-field="color"]').value
        }));
    }

    static async #add() {
        this.#rows = [...this.#readRows(), { name: "", formula: "", color: DEFAULT_COLOR }];
        await this.render();
        this.element.querySelector('.lazopt-modifier-row:last-child [data-field="name"]').focus();
    }

    static #remove(_event, target) {
        this.#rows = this.#readRows();
        this.#rows.splice(Number(target.dataset.index), 1);
        return this.render();
    }

    static async #save() {
        if (!game.user.isGM || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
        this.#rows = this.#readRows();
        const result = prepareModifiers(this.#rows, formula => Roll.validate(formula));
        if (result.invalidRow) {
            ui.notifications.warn(game.i18n.format(`${I18N}.InvalidRow`, { row: result.invalidRow }));
            return;
        }
        await saveEditor(this, async () => {
            await game.settings.set(MODULE_ID, MODIFIERS_KEY, result.modifiers);
            this.#rows = result.modifiers;
        }, `${I18N}.Saved`);
    }
}
