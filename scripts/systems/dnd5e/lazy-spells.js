import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { SpellRows, bindSpellRow } from "./spell-rows.js";

const HELPER = "dnd5e-itemContext";

/** Ленивое содержимое строк; сами строки остаются для штатного поиска и сортировки. */
export class Dnd5eLazySpells extends Feature {
    static id = "dnd5eLazySpells";
    static systems = ["dnd5e"];
    static section = "native";
    static icon = "fa-solid fa-book-sparkles";

    #contexts = new WeakMap();
    #prepared = new WeakMap();
    #sheets = new Map();

    onEnable() {
        const Base = dnd5e.applications.actor.BaseActorSheet;
        const Inventory = customElements.get("dnd5e-inventory");
        const methods = ["_onAction", "_cacheSections", "_onResize", "_onChangeInput", "_onChangeInputDelta", "_onAdjustInput"];
        if (typeof Base?.prototype._prepareSpellsContext !== "function"
            || typeof Base.prototype._applyItemTooltips !== "function"
            || typeof Handlebars.helpers[HELPER] !== "function"
            || methods.some(name => typeof Inventory?.prototype[name] !== "function")) {
            throw new Error("Lazy spells: unsupported dnd5e inventory API");
        }

        // Откат методов и обработчиков выполняется до штатной перерисовки листов.
        this.onCleanup(() => {
            for (const rows of this.#sheets.values()) rows.destroy();
            this.#sheets.clear();
            this.#contexts = new WeakMap();
            this.#prepared = new WeakMap();
            this.#refresh(Base);
        });

        const feature = this;
        this.patch(Base.prototype, "_prepareSpellsContext", original => async function(context, options) {
            const result = await original.call(this, context, options);
            if (feature.active && ["character", "npc"].includes(this.actor.type)
                && this.options.elements.inventory === "dnd5e-inventory") {
                const rows = new SpellRows();
                feature.#contexts.set(result.itemContext, rows);
                feature.#prepared.set(this, rows);
            }
            return result;
        });

        // Используем штатный блок шаблона: колонки, активности и сторонние изменения сохраняются.
        this.patch(Handlebars.helpers, HELPER, original => function(item, options) {
            const root = options?.data?.root;
            const rows = root?.tab?.id === "spells" && feature.#contexts.get(root.itemContext);
            if (!feature.active || !rows || item?.type !== "spell") return original.call(this, item, options);
            return rows.render(item, root.itemContext[item.id], () => original.call(this, item, options));
        });

        this.patch(Base.prototype, "changeTab", original => function(...args) {
            const result = original.apply(this, args);
            // Lazy Tabs может удалить вкладку уже после возврата оригинального changeTab.
            queueMicrotask(() => {
                const rows = feature.#sheets.get(this);
                if (rows && !rows.element.isConnected) {
                    rows.destroy();
                    feature.#sheets.delete(this);
                }
            });
            return result;
        });

        this.hook("renderBaseActorSheet", sheet => {
            const part = sheet.parts.spells;
            const previous = this.#sheets.get(sheet);
            if (previous?.element === part) return;
            previous?.destroy();
            this.#sheets.delete(sheet);
            if (!part) return;
            // Токен привязывает заглушки к конкретному контексту, включая несколько листов одного актёра.
            const token = part.querySelector("[data-lazopt-spell]")?.dataset.lazoptSpell;
            if (!token) return;
            const rows = this.#prepared.get(sheet);
            if (rows?.token !== token) return;
            rows.mount(part, row => bindSpellRow(row, sheet));
            this.#sheets.set(sheet, rows);
        });
        this.hook("closeBaseActorSheet", sheet => {
            this.#sheets.get(sheet)?.destroy();
            this.#sheets.delete(sheet);
        });
        this.#refresh(Base);
    }

    #refresh(Base) {
        for (const sheet of foundry.applications.instances.values()) {
            if (!(sheet instanceof Base) || !sheet.rendered) continue;
            sheet.render().catch(error => log.error("Lazy spells: failed to refresh sheet", error));
        }
    }
}
