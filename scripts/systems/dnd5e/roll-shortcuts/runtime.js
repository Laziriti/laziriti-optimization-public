import { MODULE_ID } from "../../../constants.js";
import { Feature } from "../../../core/feature.js";
import { ModifierSelection, styleModifier, ENABLED_KEY, MODIFIERS_KEY, SHORTCUTS_I18N } from "./model.js";

/** Мировые настройки доступны всем клиентам, запись Foundry разрешает только ГМу. */
export function registerRollShortcutSettings() {
    if (game.system.id !== "dnd5e") return;
    const { ArrayField, SchemaField, StringField } = foundry.data.fields;
    game.settings.register(MODULE_ID, MODIFIERS_KEY, {
        scope: "world", config: false, default: [],
        type: new ArrayField(new SchemaField({
            name: new StringField({ required: true, nullable: false, blank: false }),
            // Пустой цвет сохраняет совместимость с ранее созданными модификаторами.
            color: new StringField({ required: false, nullable: false, blank: true, initial: "",
                validate: value => !value || /^#[0-9a-f]{6}$/i.test(value) }),
            formula: new StringField({ required: true, nullable: false, blank: false,
                validate: value => Roll.validate(value) })
        })),
        onChange: () => rollShortcuts.refresh()
    });
    Hooks.on("updateSetting", setting => {
        if (setting.key === `${MODULE_ID}.${ENABLED_KEY}`) syncRollShortcuts();
    });
}

export function syncRollShortcuts() {
    if (!game.ready || game.system.id !== "dnd5e") return;
    if (game.settings.get(MODULE_ID, ENABLED_KEY)) rollShortcuts.enable({});
    else rollShortcuts.disable();
}

/** Приёмник у всех участников, независимо от доступности меню управления ГМа. */
export class RollShortcutsRuntime extends Feature {
    static id = "dnd5eRollShortcutsRuntime";
    #bars = new Set();
    #selections = new WeakMap();

    onEnable() {
        this.hook("renderApplicationV2", app => this.#decorate(app));
        this.hook("closeApplicationV2", app => { this.#selections.delete(app); this.#prune(); });
        this.onCleanup(() => { this.#clear(); this.#selections = new WeakMap(); });
        this.refresh();
    }

    refresh() {
        if (!this.active) return;
        this.#clear();
        for (const app of foundry.applications.instances.values()) this.#decorate(app);
    }

    #clear() {
        for (const bar of this.#bars) bar.remove();
        this.#bars.clear();
    }

    #prune() {
        for (const bar of this.#bars) if (!bar.isConnected) this.#bars.delete(bar);
    }

    #decorate(app) {
        const Dialog = globalThis.dnd5e?.applications?.dice?.RollConfigurationDialog;
        if (!Dialog || !(app instanceof Dialog) || !app.element) return;
        this.#prune();
        const modifiers = game.settings.get(MODULE_ID, MODIFIERS_KEY);
        if (!modifiers.length) return;
        let fields = this.#selections.get(app);
        if (!fields) this.#selections.set(app, fields = new Map());
        const occurrences = new Map();
        const keys = modifiers.map(({ name, formula }) => {
            const key = JSON.stringify([name, formula]);
            const occurrence = occurrences.get(key) ?? 0;
            occurrences.set(key, occurrence + 1);
            return `${key}:${occurrence}`;
        });

        // Урон может содержать несколько бросков: кнопки принадлежат конкретному полю.
        for (const input of app.element.querySelectorAll('input[name^="roll."][name$=".situational"]')) {
            const group = input.closest(".form-group");
            if (!group) continue;
            let selection = fields.get(input.name);
            if (!selection) fields.set(input.name, selection = new ModifierSelection());
            selection.sync(input.value);
            const updateButtons = bar => {
                Array.from(bar.children).forEach((button, index) => {
                    button.setAttribute("aria-pressed", String(selection.has(keys[index])));
                });
            };
            if (group.nextElementSibling?.classList.contains("lazopt-roll-shortcuts")) {
                updateButtons(group.nextElementSibling);
                continue;
            }
            const doc = input.ownerDocument;
            const bar = doc.createElement("div");
            bar.className = "lazopt-roll-shortcuts";
            bar.setAttribute("role", "group");
            bar.setAttribute("aria-label", game.i18n.localize(`${SHORTCUTS_I18N}.Name`));
            for (const [index, modifier] of modifiers.entries()) {
                const button = doc.createElement("button");
                button.type = "button";
                button.className = "lazopt-modifier-chip";
                button.textContent = modifier.name;
                button.title = modifier.formula;
                styleModifier(button, modifier.color);
                // Не даём blur поля запустить перерисовку раньше самого клика.
                button.addEventListener("pointerdown", event => {
                    if (event.button === 0) event.preventDefault();
                });
                button.addEventListener("click", event => {
                    event.preventDefault();
                    event.stopPropagation();
                    selection.sync(input.value);
                    input.value = selection.toggle(keys[index], modifier.formula);
                    updateButtons(bar);
                    // Система сама пересобирает бросок и перерисовывает часть formulas.
                    input.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
                });
                bar.append(button);
            }
            updateButtons(bar);
            group.after(bar);
            this.#bars.add(bar);
        }
    }
}

export const rollShortcuts = new RollShortcutsRuntime();
