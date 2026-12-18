import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.dnd5eLazyTabs";

const ACTOR_TYPES = ["character", "npc"];
const TAB_IDS = ["details", "inventory", "features", "spells", "effects", "biography", "bastion", "specialTraits"];

/** Методы BaseActorSheet, от которых зависит фича; если их нет — версия dnd5e не поддерживается. */
const REQUIRED = ["_configureRenderOptions", "changeTab", "_renderAttunement", "_renderCreateInventory", "_renderContainers"];

/**
 * Lazy Tabs (dnd5e) — вкладки нативных листов актёров рендерятся только по требованию.
 *
 * Лист dnd5e (ApplicationV2) состоит из частей (parts), и каждая вкладка — отдельная часть.
 * Ядро рендерит их все при каждой перерисовке, хотя видна одна. Здесь из списка
 * рендеримых частей убираются все вкладки, кроме активной (и «постоянных»), а при
 * переключении лист перерисовывается целиком, уже с новой вкладкой; прежняя убирается из DOM.
 * Заодно каждое обновление предмета перерисовывает одну вкладку вместо всех.
 *
 * Перерисовка именно полная, а не одной части: _onRender листа не рассчитан на частичный
 * рендер (дублирует слушатели на нетронутых частях).
 *
 * Обход особенностей dnd5e (проверено на 6.0.6):
 *   — _renderContainers ядро системы вызывает только при первом рендере, поэтому
 *     новую вкладку перекладываем в контейнер сами;
 *   — _renderAttunement / _renderCreateInventory ждут часть «inventory» и падают без неё;
 *   — меню избранного листа персонажа берёт обработчик из элемента вкладки «features»
 *     при первом рендере — на первом рендере её отрисовываем и затем выгружаем,
 *     а меню контейнеров инвентаря создаём сами, когда вкладка «inventory» появится.
 */
export class Dnd5eLazyTabs extends Feature {
    static id = "dnd5eLazyTabs";
    static systems = ["dnd5e"];
    static icon = "fa-solid fa-layer-group";
    static section = "native";

    static defineSettings() {
        const { BooleanField, SetField, StringField } = foundry.data.fields;

        const choices = ids => Object.fromEntries(ids.map(id => [id, `${I18N}.Choices.${id}`]));
        return {
            actorTypes: {
                type: new SetField(new StringField({ choices: choices(ACTOR_TYPES) })),
                default: ACTOR_TYPES
            },
            unloadInactive: {
                type: new BooleanField({ initial: true }),
                default: true
            },
            eagerTabs: {
                type: new SetField(new StringField({ choices: choices(TAB_IDS) })),
                default: []
            }
        };
    }

    /** @type {WeakMap<object, {scroll: Map<string, number>, featuresEl: HTMLElement|null, containersMenu: boolean}>} */
    #states = new WeakMap();

    onEnable() {
        const Base = dnd5e.applications.actor.BaseActorSheet;
        for (const name of REQUIRED) {
            if (typeof Base.prototype[name] !== "function") {
                throw new Error(`Unsupported dnd5e version: BaseActorSheet.${name} not found`);
            }
        }

        // Выполняется последним (очистка идёт в обратном порядке): когда методы уже возвращены.
        this.onCleanup(() => this.#refreshOpenSheets(Base, { fixContainers: true }));

        const feature = this;

        this.patch(Base.prototype, "_configureRenderOptions", original => function(options) {
            // Родительский метод асинхронный, но options.parts выставляется до первого await.
            const result = original.call(this, options);
            feature.#filterParts(this, options);
            return result;
        });

        this.patch(Base.prototype, "changeTab", original => function(tab, group, options) {
            const previous = this.tabGroups.primary;
            const previousElement = this.parts[previous];
            original.call(this, tab, group, options);
            if ((group === "primary") && (this.tabGroups.primary === tab) && (previous !== tab)) {
                feature.#onTabChanged(this, previous, previousElement);
            }
        });

        this.patch(Base.prototype, "_renderAttunement", original => function(context, options) {
            if (feature.#supports(this) && !this.element.querySelector('[data-application-part="inventory"] .middle')) return;
            return original.call(this, context, options);
        });

        this.patch(Base.prototype, "_renderCreateInventory", original => function() {
            if (feature.#supports(this) && !this.element.querySelector('[data-application-part="inventory"] .bottom')) return;
            return original.call(this);
        });

        this.hook("renderBaseActorSheet", (sheet, _element, context, options) => this.#afterRender(sheet, context, options));

        this.#refreshOpenSheets(Base);
    }

    /* ---------------------------------------------------- */

    #supports(sheet) {
        return this.active && this.config.actorTypes.has(sheet.actor?.type);
    }

    #state(sheet, isFirstRender = false) {
        let state = this.#states.get(sheet);
        if (isFirstRender || !state) {
            // Лист был открыт до включения фичи — меню dnd5e создавал сам, повторно не трогаем.
            state = { scroll: new Map(), featuresEl: null, containersMenu: !isFirstRender };
            this.#states.set(sheet, state);
        }
        return state;
    }

    /** Все id вкладок листа и те из них, что доступны сейчас (у вкладки может быть condition). */
    #tabs(sheet) {
        const all = sheet.constructor.TABS.map(({ tab }) => tab);
        const available = sheet.constructor.TABS
            .filter(({ condition }) => !condition || condition(sheet.document))
            .map(({ tab }) => tab);
        return { all: new Set(all), available };
    }

    /* ---------------------------------------------------- */

    /** Оставить в рендере только активную вкладку, постоянные и (если не выгружаем) уже загруженные. */
    #filterParts(sheet, options) {
        if (!this.#supports(sheet) || !options.parts) return;

        const { all, available } = this.#tabs(sheet);
        if (!available.length) return;

        const wanted = (options.isFirstRender && options.tab) ? options.tab : sheet.tabGroups.primary;
        const active = available.includes(wanted) ? wanted : available[0];

        const keep = new Set([active, ...this.config.eagerTabs]);
        if (!this.config.unloadInactive) {
            for (const id of all) if (sheet.parts[id]) keep.add(id);
        }
        // Меню избранного создаётся из элемента этой вкладки — после первого рендера она выгрузится.
        if (options.isFirstRender && (sheet.actor.type === "character")) keep.add("features");

        options.parts = options.parts.filter(id => !all.has(id) || keep.has(id));
    }

    #onTabChanged(sheet, previous, previousElement) {
        if (!this.#supports(sheet)) return;

        if (previousElement) this.#state(sheet).scroll.set(previous, previousElement.scrollTop);

        // Части новой вкладки ещё нет — перерисовываем лист; убирать старую будем после рендера.
        if (!sheet.parts[sheet.tabGroups.primary]) {
            sheet.render().catch(error => log.error("Lazy tabs: failed to render sheet", error));
        }
        else this.#prune(sheet);
    }

    #afterRender(sheet, context, options) {
        if (!this.#supports(sheet)) return;

        const state = this.#state(sheet, options.isFirstRender);

        if (options.isFirstRender && (sheet.actor.type === "character")) {
            const inventory = sheet.options.elements.inventory;
            state.featuresEl = sheet.element.querySelector(`[data-tab="features"] ${inventory}`);
            state.containersMenu = Boolean(sheet.element.querySelector(`[data-tab="inventory"] ${inventory}`));
        }

        // Новая часть добавляется в конец окна — переносим в контейнер вкладок.
        sheet._renderContainers(context, options);

        this.#prune(sheet);
        this.#createContainersMenu(sheet, state);
        this.#restoreScroll(sheet, state);
    }

    /** Убрать из DOM неактивные вкладки (кроме постоянных). */
    #prune(sheet) {
        if (!this.config.unloadInactive) return;

        const { all } = this.#tabs(sheet);
        const state = this.#state(sheet);
        const active = sheet.tabGroups.primary;

        for (const id of all) {
            if ((id === active) || this.config.eagerTabs.has(id)) continue;
            const element = sheet.parts[id];
            if (!element) continue;

            if (this.#hasUnsavedEditor(element)) continue;

            state.scroll.set(id, element.scrollTop);
            element.remove();
            delete sheet.parts[id];
        }
    }

    /**
     * В вкладке есть редактор (биография) с несохранённым текстом: в ваниле вкладка лишь скрывается и черновик живёт дальше.
     * Удаление элемента сохранило бы его в disconnectedCallback, но событие change уже не дойдёт до формы — правки пропали бы.
     * Такую вкладку оставляем в DOM до следующей выгрузки.
     */
    #hasUnsavedEditor(element) {
        for (const editor of element.querySelectorAll("prose-mirror")) {
            if (editor.value !== editor._value) return true;
        }
        return false;
    }

    /** Меню контейнеров (рюкзаки) dnd5e создаёт при первом рендере, только если вкладка инвентаря уже есть. */
    #createContainersMenu(sheet, state) {
        if (state.containersMenu || !state.featuresEl || (sheet.actor.type !== "character")) return;

        const inventory = sheet.element.querySelector(`[data-tab="inventory"] ${sheet.options.elements.inventory}`);
        if (!inventory) return;

        state.containersMenu = true;
        new dnd5e.applications.ContextMenu5e(sheet.element, ".containers [data-item-id]", [], {
            onOpen: (...args) => state.featuresEl._onOpenContextMenu(...args),
            jQuery: false
        });
    }

    #restoreScroll(sheet, state) {
        const active = sheet.tabGroups.primary;
        const top = state.scroll.get(active);
        const element = sheet.parts[active];
        if ((top === undefined) || !element) return;

        state.scroll.delete(active);
        element.scrollTop = top;
    }

    /* ---------------------------------------------------- */

    #refreshOpenSheets(Base, { fixContainers = false } = {}) {
        for (const app of foundry.applications.instances.values()) {
            if (!(app instanceof Base) || !app.rendered || !this.config.actorTypes.has(app.actor?.type)) continue;

            app.render()
                .then(() => fixContainers && app._renderContainers({}, {}))
                .catch(error => log.error("Lazy tabs: failed to refresh sheet", error));
        }
    }
}
