import { canEditFeatureSetting, sameSettingValue } from "./settings-utils.js";
import { interfaceScale } from "../utils/applications.js";
import { setToolStatus } from "../utils/tool-status.js";
import { I18N, MODULE_ID } from "../constants.js";
import { registry, STATE_HOOK, LOCK_HOOK } from "./registry.js";
import { FEATURE_KINDS } from "./feature.js";
import { exportSettings, importSettings } from "./settings-io.js";
import { modified, profiles, readList, saveList, showReport } from "./settings-tools.js";
import { featureNews } from "./feature-news.js";

import { RememberedWindowSize } from "./remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const { SetField } = foundry.data.fields;

/** Начиная с такого числа вариантов над списком флажков появляется строка поиска. */
const LIST_FILTER_MIN = 10;

/** Навигация живёт только до перезагрузки страницы, отдельно для каждого вида меню. */
const menuSessions = new Map();

/** Части окна, общие для всех окон настроек (порядок задаёт порядок в DOM). */
export const MENU_PARTS = {
    tabs: {
        template: `modules/${MODULE_ID}/templates/settings-nav.hbs`,
        scrollable: [".lazopt-nav"]
    },
    body: {
        template: `modules/${MODULE_ID}/templates/settings-menu.hbs`,
        scrollable: [".lazopt-tab"]
    },
    footer: {
        template: "templates/generic/form-footer.hbs"
    }
};

/**
 * Основа окон настроек: слева список оптимизаций, справа настройки выбранной.
 * Изменения применяются сразу (submitOnChange), без перезагрузки.
 *
 * Наследник решает, какие фичи показывать (`_features`) и что добавить к окну.
 */
export class FeaturesMenu extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        tag: "form",
        classes: [MODULE_ID, "lazopt-settings"],
        window: {
            contentClasses: ["standard-form", "lazopt-form-layout", "lazopt-tool"],
            resizable: true
        },
        form: {
            handler: FeaturesMenu.#onSubmit,
            submitOnChange: true,
            closeOnSubmit: false
        },
        actions: {
            resetDefaults: FeaturesMenu.#onResetDefaults,
            clearFilters: FeaturesMenu.#onClearFilters,
            exportSettings: FeaturesMenu.#onExportSettings,
            importSettings: FeaturesMenu.#onImportSettings,
            profiles: async function() {
                if ((await profiles())?.applied) await this.render();
            },
            report: showReport,
            favorite: FeaturesMenu.#onFavorite,
            openFeature: FeaturesMenu.#onOpenFeature,
            saveTextarea: FeaturesMenu.#onSaveTextarea
        }
    };

    static TABS = {
        features: { tabs: [], initial: null }
    };

    static PARTS = MENU_PARTS;

    #stateHook = null;
    #lockHook = null;
    #viewedNews = null;
    #fieldCleanups = [];

    /** Строка поиска и выбранный тип фич — переживают перерисовку окна. */
    #query = menuSessions.get(this.constructor)?.query ?? "";
    #kind = menuSessions.get(this.constructor)?.kind ?? "all";
    #state = menuSessions.get(this.constructor)?.state ?? "all";
    #favorites = new Set(readList("favorites"));
    #restoreSession = true;

    /** Строки поиска над длинными списками флажков (по имени поля) — тоже переживают перерисовку. */
    #listQueries = new Map();

    /**
     * Размеры окон заданы в пикселях для шрифта 16px; при крупном шрифте Foundry
     * (настройки интерфейса) окно растёт пропорционально, иначе всё упирается в края.
     * @override
     */
    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        const scale = interfaceScale();

        for (const dimension of ["width", "height"]) {
            if (typeof config.position?.[dimension] === "number") config.position[dimension] *= scale;
        }
        return config;
    }

    /* ---------------------------------------------------- */

    /**
     * Фичи, показываемые в этом окне.
     * @returns {import("./feature.js").Feature[]}
     * @abstract
     */
    _features() {
        return [];
    }

    /** Фичи одного раздела (`static section`) идут подряд, разделы — в порядке первого появления. */
    _groupedFeatures() {
        const features = this._features();
        const order = [...new Set(features.map(feature => feature.constructor.section ?? null))];
        return features.toSorted((a, b) =>
            order.indexOf(a.constructor.section ?? null) - order.indexOf(b.constructor.section ?? null)
        );
    }

    /** Переход из глобального поиска к фиче, в том числе скрытой текущим фильтром. */
    openFeatureSettings(featureId) {
        this.#state = "all";
        this.#query = "";
        this.#kind = "all";
        return this.render({ force: true, tab: { features: featureId } });
    }

    /* ---------------------------------------------------- */

    /** Вкладки строятся из списка фич окна. */
    /** @override */
    _getTabsConfig(group) {
        if (group !== "features") return super._getTabsConfig(group);

        const tabs = this._groupedFeatures().map(feature => ({
            id: feature.id,
            icon: feature.constructor.icon,
            label: `${feature.constructor.i18nKey}.Name`
        }));

        const saved = menuSessions.get(this.constructor)?.feature;
        const initial = tabs.some(tab => tab.id === saved) ? saved : (tabs[0]?.id ?? null);
        if (this.tabGroups.features && !tabs.some(tab => tab.id === this.tabGroups.features)) this.tabGroups.features = null;
        return { tabs, initial };
    }

    /** @override */
    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const tabs = context.tabs ?? {};
        const features = this._groupedFeatures();

        // Список слева: подзаголовки разделов (если их больше одного) и индикатор «работает».
        const hasSections = new Set(features.map(feature => feature.constructor.section ?? null)).size > 1;
        let lastSection = null;

        const loc = key => game.i18n.has(key) ? game.i18n.localize(key) : "";
        // Текст для поиска: название и описание фичи, названия и описания её настроек.
        const searchText = FeatureClass => {
            const i18n = FeatureClass.i18nKey;
            const keys = [`${i18n}.Name`, `${i18n}.Hint`];
            for (const key of Object.keys(FeatureClass.defineSettings())) {
                keys.push(`${i18n}.Settings.${key}.Name`, `${i18n}.Settings.${key}.Hint`);
            }
            return keys.map(loc).join(" ").toLocaleLowerCase();
        };

        context.nav = features.map(feature => {
            const FeatureClass = feature.constructor;
            const section = FeatureClass.section ?? null;
            const heading = (hasSections && section && (section !== lastSection)) ? `${I18N}.Sections.${section}` : null;
            lastSection = section;

            return {
                id: feature.id,
                icon: FeatureClass.icon,
                label: `${FeatureClass.i18nKey}.Name`,
                cssClass: tabs[feature.id]?.cssClass ?? "",
                active: feature.active,
                favorite: this.#favorites.has(feature.id),
                heading,
                kind: FeatureClass.kind,
                gmOnly: FeatureClass.gmOnly,
                locked: registry.isLocked(feature.id),
                news: featureNews.status(feature.id).badge,
                search: searchText(FeatureClass)
            };
        });

        // Фильтр по типу показываем, только если в окне больше одного типа.
        const presentKinds = new Set(features.map(feature => feature.constructor.kind));
        if ((this.#kind !== "all") && !presentKinds.has(this.#kind)) this.#kind = "all";
        context.kinds = FEATURE_KINDS.filter(id => presentKinds.has(id)).map(id => ({
            id,
            label: `${I18N}.Kinds.${id}`,
            selected: this.#kind === id
        }));
        context.showKinds = context.kinds.length > 1;
        context.kindAllSelected = this.#kind === "all";

        context.features = features.map(feature => {
            const FeatureClass = feature.constructor;
            const i18n = FeatureClass.i18nKey;
            const defs = FeatureClass.defineSettings();
            const news = this.#viewedNews?.id === feature.id ? this.#viewedNews.news : featureNews.status(feature.id);

            const groups = new Map();
            for (const [key, def] of Object.entries(defs)) {
                const groupId = def.group ?? "general";
                if (!groups.has(groupId)) {
                    groups.set(groupId, {
                        id: groupId,
                        label: def.group ? `${i18n}.Groups.${def.group}` : null,
                        params: []
                    });
                }
                groups.get(groupId).params.push({ ...this.#prepareField(feature.id, key), news: news.settings[key] });
            }

            const enabledLabel = FeatureClass.shared ? "LAZOPT.Menu.PersonalEnabled"
                : FeatureClass.enabledScope === "world" ? "LAZOPT.Menu.WorldEnabled" : "LAZOPT.Menu.Enabled";

            return {
                id: feature.id,
                tab: tabs[feature.id],
                favorite: this.#favorites.has(feature.id),
                icon: FeatureClass.icon,
                label: `${i18n}.Name`,
                hint: `${i18n}.Hint`,
                news: news.badge,
                active: feature.active,
                gmOnly: FeatureClass.gmOnly,
                gmBadge: FeatureClass.shared ? "LAZOPT.Menu.GmManaged" : "LAZOPT.Menu.GmOnly",
                locked: registry.isLocked(feature.id),
                enabled: this.#prepareField(feature.id, "enabled", enabledLabel, null),
                canOpen: typeof feature.open === "function",
                groups: [...groups.values()]
            };
        });

        context.buttons = [
            {
                type: "button",
                action: "resetDefaults",
                icon: "fa-solid fa-arrow-rotate-left",
                label: "LAZOPT.Menu.Reset"
            },
            { type: "button", action: "close", cssClass: "lazopt-primary-action", icon: "fa-solid fa-check", label: "LAZOPT.Menu.Done" }
        ];

        return context;
    }

    static #onOpenFeature(_event, target) {
        const feature = registry.features.get(target.dataset.feature);
        if (feature?.active && !registry.isLocked(feature.id)) return feature.open?.();
    }

    #prepareField(featureId, key, label, hint) {
        const id = `${MODULE_ID}.${featureId}.${key}`;
        const config = game.settings.settings.get(id);
        const field = config.type;
        let value = game.settings.get(MODULE_ID, `${featureId}.${key}`);

        const entry = {
            field,
            name: id,
            label: label ?? config.label,
            hint: hint === null ? null : (hint ?? config.hint),
            disabled: !canEditFeatureSetting(config),
            world: config.scope === "world",
            textarea: config.textarea,
            checkboxes: false,
            choices: null
        };

        // Подписи вариантов локализуем здесь — поле создавалось до загрузки переводов.
        if (field instanceof SetField) {
            value = value instanceof Set ? [...value] : Array.from(value ?? []);
            entry.checkboxes = true;
            const rawChoices = field.element.choices;
            const source = (typeof rawChoices === "function") ? rawChoices() : (rawChoices ?? {});
            entry.choices = Object.fromEntries(
                Object.entries(source).map(([k, v]) => [k, game.i18n.localize(v)])
            );
        }

        entry.value = value;
        return entry;
    }

    /* ---------------------------------------------------- */

    /** @override */
    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);
        this.#stateHook = Hooks.on(STATE_HOOK, (featureId, active) => this.#updateStatus(featureId, active));
        // Мастер изменил запреты — перерисовываем окно, чтобы заблокировать/разблокировать поля.
        this.#lockHook = Hooks.on(LOCK_HOOK, () => this.render());
    }

    /** @override */
    async _onRender(context, options) {
        await super._onRender(context, options);

        const root = this.element;
        const footer = root.querySelector(".form-footer");
        if (footer && !footer.querySelector(".lazopt-form-status")) {
            footer.classList.add("lazopt-form-actions");
            footer.insertAdjacentHTML("afterbegin", '<div class="lazopt-form-status"></div>');
        }
        const navigation = root.querySelector(".lazopt-nav");
        if (navigation && !navigation.dataset.keyboard) {
            navigation.dataset.keyboard = "1";
            navigation.addEventListener("keydown", event => {
                if (!["Enter", " "].includes(event.key) || !event.target.matches("a[data-tab]")) return;
                event.preventDefault();
                event.target.click();
            });
        }
        const state = root.querySelector("[data-lazopt-state]");
        if (state && !state.dataset.bound) {
            state.dataset.bound = "1";
            state.addEventListener("change", event => {
                event.stopPropagation();
                this.#state = state.value;
                this.#applyFilter();
            });
        }
        const input = root.querySelector("[data-lazopt-search]");
        if (input && !input.dataset.bound) {
            input.dataset.bound = "1";
            input.value = this.#query;
            input.addEventListener("input", () => {
                this.#query = input.value;
                this.#applyFilter();
            });
            // Поле поиска не настройка: change не должен отправлять форму (submitOnChange), Enter — тоже.
            input.addEventListener("change", event => event.stopPropagation());
            input.addEventListener("keydown", event => {
                if (event.key === "Enter") event.preventDefault();
            });
        }

        const select = root.querySelector("select[data-lazopt-kind]");
        if (select && !select.dataset.bound) {
            select.dataset.bound = "1";
            select.addEventListener("change", event => {
                // Фильтр не настройка: не отправляем форму (submitOnChange).
                event.stopPropagation();
                this.#kind = select.value;
                this.#applyFilter();
            });
        }

        for (const cleanup of this.#fieldCleanups.splice(0)) cleanup();
        for (const feature of this._features()) {
            const cleanup = feature.decorateSettings?.(root, () => this.render({ parts: ["body"] }));
            if (cleanup) this.#fieldCleanups.push(cleanup);
        }
        for (const list of root.querySelectorAll(".lazopt-checkboxes multi-checkbox")) {
            if (!list.dataset.lazoptCustomPicker) this.#bindListFilter(list);
        }

        this.#applyFilter();

        if (this.#restoreSession) {
            const saved = menuSessions.get(this.constructor);
            const nav = root.querySelector(".lazopt-nav");
            if (nav && saved) nav.scrollTop = saved.navScroll;
            if (saved && saved.feature === this.tabGroups.features) {
                const tab = root.querySelector(`.lazopt-tab[data-tab="${saved.feature}"]`);
                if (tab) tab.scrollTop = saved.bodyScroll;
            }
            this.#restoreSession = false;
        }
        this.#viewFeatureNews();
    }

    /** Прочитанной считается только открытая вкладка, а не все отрисованные скрытые секции. */
    changeTab(tab, group, options = {}) {
        const result = super.changeTab(tab, group, options);
        if (group === "features") this.#viewFeatureNews();
        return result;
    }

    #viewFeatureNews() {
        const id = this.tabGroups.features;
        if (!id || !this._features().some(feature => feature.id === id)) return;
        if (this.#viewedNews?.id !== id) {
            // В открытой вкладке плашки остаются до ухода с неё, включая перерисовки формы.
            if (this.#viewedNews) {
                const previous = this.#viewedNews.id;
                for (const badge of this.element.querySelectorAll(`.lazopt-tab[data-tab="${previous}"] .lazopt-news`)) badge.remove();
                for (const field of this.element.querySelectorAll(`.lazopt-tab[data-tab="${previous}"] .lazopt-setting-news`)) {
                    field.classList.remove("lazopt-setting-news");
                }
            }
            this.#viewedNews = { id, news: featureNews.status(id) };
        }
        featureNews.markViewed(id);
        for (const badge of this.element.querySelectorAll(`.lazopt-nav [data-tab="${id}"] .lazopt-news`)) badge.remove();
    }

    /** Строка поиска над длинным списком флажков: скрывает неподходящие варианты, значения не трогает. */
    #bindListFilter(list) {
        if (list.querySelectorAll("label").length < LIST_FILTER_MIN) return;

        const fields = list.parentElement;
        if (fields.previousElementSibling?.matches("input[data-lazopt-list-search]")) return;

        const name = list.getAttribute("name");
        const input = document.createElement("input");
        input.type = "search";
        input.autocomplete = "off";
        input.className = "lazopt-list-search";
        input.dataset.lazoptListSearch = "";
        input.placeholder = game.i18n.localize("LAZOPT.Menu.ListSearch");
        input.value = this.#listQueries.get(name) ?? "";

        const apply = () => {
            const terms = input.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
            for (const label of list.querySelectorAll("label")) {
                const text = label.textContent.toLocaleLowerCase();
                label.hidden = !terms.every(term => text.includes(term));
            }
        };

        input.addEventListener("input", () => {
            this.#listQueries.set(name, input.value);
            apply();
        });
        // Поле поиска не настройка: ни change, ни Enter не должны отправлять форму.
        input.addEventListener("change", event => event.stopPropagation());
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") event.preventDefault();
        });

        fields.before(input);
        apply();
    }

    static #onFavorite(_event, button) {
        const id = button.closest("[data-tab]").dataset.tab;
        const favorites = new Set(readList("favorites"));
        if (favorites.has(id)) favorites.delete(id);
        else favorites.add(id);
        saveList("favorites", [...favorites]);
        this.#favorites = favorites;
        button.setAttribute("aria-pressed", String(favorites.has(id)));
        const item = this.element.querySelector(`.lazopt-nav [data-tab="${id}"]`);
        item.dataset.favorite = String(favorites.has(id));
        this.#applyFilter();
    }

    static #onClearFilters() {
        this.#state = "all";
        this.#query = "";
        this.#kind = "all";
        const input = this.element.querySelector("[data-lazopt-search]");
        input.value = "";
        this.#applyFilter();
        input.focus();
    }

    /** Скрыть в списке слева фичи, не подходящие под поиск и тип. Содержимое вкладок не перерисовывается. */
    #applyFilter() {
        const nav = this.element?.querySelector(".lazopt-nav");
        if (!nav) return;

        const terms = this.#query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
        const filtering = this.#state !== "all" || this.#kind !== "all" || terms.length > 0;
        const state = this.element.querySelector("[data-lazopt-state]");
        if (state) state.value = this.#state;

        const select = this.element.querySelector("select[data-lazopt-kind]");
        if (select) select.value = this.#kind;

        let visible = 0;
        let heading = null;
        let headingVisible = false;
        const closeHeading = () => {
            if (heading) heading.hidden = !headingVisible;
        };

        for (const element of nav.querySelectorAll(":scope > .lazopt-nav-heading, :scope > a[data-tab]")) {
            if (element.classList.contains("lazopt-nav-heading")) {
                closeHeading();
                heading = element;
                headingVisible = false;
                continue;
            }

            const id = element.dataset.tab;
            const matchesState = this.#state === "all"
                || (this.#state === "active" && element.dataset.active === "true")
                || (this.#state === "favorite" && this.#favorites.has(id))
                || (this.#state === "modified" && modified(id))
                || (this.#state === "error" && registry.diagnostics.get(id)?.state === "error");
            const matches = matchesState && ((this.#kind === "all") || (element.dataset.kind === this.#kind))
                && terms.every(term => (element.dataset.search ?? "").includes(term));
            element.hidden = !matches;

            if (matches) {
                visible++;
                headingVisible = true;
            }
        }
        closeHeading();

        const empty = nav.querySelector(".lazopt-nav-empty");
        const noMatches = filtering && !visible;
        if (empty) empty.hidden = !noMatches;
        const panel = this.element.querySelector(".lazopt-filter-empty");
        if (panel) {
            panel.hidden = !noMatches;
            panel.querySelector("span").textContent = this.#query.trim()
                ? game.i18n.format("LAZOPT.Menu.QueryEmpty", { query: this.#query.trim() })
                : game.i18n.localize("LAZOPT.Menu.SearchEmpty");
        }
        const reset = this.element.querySelector('[data-action="resetDefaults"]');
        if (reset) reset.disabled = !visible;
        const footer = this.element.querySelector(".form-footer");
        if (footer) setToolStatus(footer, game.i18n.format("LAZOPT.Menu.Visible", {
            count: visible, total: nav.querySelectorAll("a[data-tab]").length
        }), { state: visible ? "idle" : "empty" });

        // Открытая вкладка скрыта фильтром — переходим на первую подходящую.
        const current = this.tabGroups.features;
        const currentItem = nav.querySelector(`:scope > a[data-tab="${current}"]`);
        if (filtering && currentItem?.hidden) {
            const first = nav.querySelector(":scope > a[data-tab]:not([hidden])");
            if (first) this.changeTab(first.dataset.tab, "features");
        }
    }

    /** Сохраняем до _tearDown: в _onClose DOM окна уже удалён ядром. */
    async _preClose(options) {
        const feature = this.tabGroups.features;
        menuSessions.set(this.constructor, {
            feature, query: this.#query, kind: this.#kind, state: this.#state,
            navScroll: this.element?.querySelector(".lazopt-nav")?.scrollTop ?? 0,
            bodyScroll: this.element?.querySelector(`.lazopt-tab[data-tab="${feature}"]`)?.scrollTop ?? 0
        });
        this.#restoreSession = true;
        this.#viewedNews = null;
        await super._preClose(options);
    }

    /** @override */
    _onClose(options) {
        super._onClose(options);
        for (const cleanup of this.#fieldCleanups.splice(0)) cleanup();
        if (this.#stateHook !== null) Hooks.off(STATE_HOOK, this.#stateHook);
        this.#stateHook = null;
        if (this.#lockHook !== null) Hooks.off(LOCK_HOOK, this.#lockHook);
        this.#lockHook = null;
    }

    /** Обновить индикаторы без перерисовки формы (не сбивает фокус и прокрутку). */
    #updateStatus(featureId, active) {
        const navItem = this.element?.querySelector(`.lazopt-nav [data-tab="${featureId}"]`);
        if (navItem) navItem.dataset.active = String(active);

        const section = this.element?.querySelector(`.lazopt-tab[data-tab="${featureId}"]`);
        if (Boolean(section) !== this._features().some(feature => feature.id === featureId)) {
            void this.render();
            return;
        }
        if (section) {
            section.dataset.active = String(active);
            for (const input of section.querySelectorAll('input[type="checkbox"][name]')) {
                if (!input.name.startsWith(`${MODULE_ID}.${featureId}.`)) continue;
                input.checked = game.settings.get(MODULE_ID, input.name.slice(MODULE_ID.length + 1));
            }
            for (const field of section.querySelectorAll("select[name]:not([multiple]), input[type=number][name], input[type=text][name]")) {
                if (!field.name.startsWith(`${MODULE_ID}.${featureId}.`) || field.matches(":focus")) continue;
                field.value = game.settings.get(MODULE_ID, field.name.slice(MODULE_ID.length + 1));
            }
            for (const input of section.querySelectorAll(".lazopt-setting-textarea textarea")) {
                const changed = input.value !== input.defaultValue;
                const value = game.settings.get(MODULE_ID, input.dataset.name.slice(MODULE_ID.length + 1));
                input.defaultValue = value;
                if (!changed) input.value = value;
            }
            for (const button of section.querySelectorAll('[data-action="openFeature"]')) {
                button.disabled = !active || registry.isLocked(featureId);
            }
            const status = section.querySelector(".lazopt-status");
            if (status) {
                status.classList.toggle("active", active);
                status.textContent = game.i18n.localize(active ? "LAZOPT.Menu.Active" : "LAZOPT.Menu.Inactive");
            }
        }

        if (navItem && this.#state !== "all") this.#applyFilter();
        this._onStateChanged(featureId, active);
    }

    /**
     * Состояние фичи изменилось: наследник может обновить свои элементы окна.
     * @param {string} _featureId
     * @param {boolean} _active
     * @protected
     */
    _onStateChanged(_featureId, _active) {}

    /* ---------------------------------------------------- */

    static async #onSubmit(event, _form, formData) {
        if (event?.type !== "change" || event.target?.matches?.(".lazopt-setting-textarea textarea")) return;
        const prefix = `${MODULE_ID}.`;
        const values = foundry.utils.flattenObject(formData.object);

        for (const [id, value] of Object.entries(values)) {
            if (!id.startsWith(prefix)) continue;
            const config = game.settings.settings.get(id);
            if (!canEditFeatureSetting(config) || config.textarea) continue;
            if (event.target?.name !== id) continue;

            const key = id.slice(prefix.length);
            // Запрещённую мастером фичу игрок включить не может (поле заблокировано, но на всякий случай).
            const featureId = key.split(".")[0];
            if (key === `${featureId}.enabled`) {
                if (value && registry.isLocked(featureId)) continue;
            }

            const current = game.settings.get(MODULE_ID, key);
            if (sameSettingValue(current, value)) continue;

            await game.settings.set(MODULE_ID, key, value);
        }
    }

    static async #onSaveTextarea(_event, button) {
        const input = button.closest(".lazopt-setting-textarea")?.querySelector("textarea");
        const name = input?.dataset.name;
        if (input?.disabled || !name?.startsWith(`${MODULE_ID}.`)) return;
        const config = game.settings.settings.get(name);
        if (!canEditFeatureSetting(config) || !config.textarea) return;
        const key = name.slice(MODULE_ID.length + 1);
        const { value } = input;
        if (sameSettingValue(game.settings.get(MODULE_ID, key), value)) return;

        button.disabled = true;
        try {
            await game.settings.set(MODULE_ID, key, value);
            input.defaultValue = value;
        } catch (error) {
            if (!(error instanceof foundry.helpers.SocketError)) ui.notifications.error(error.message);
        } finally {
            button.disabled = false;
        }
    }

    /** Сброс параметров открытой вкладки (переключатель фичи не трогаем). */
    static async #onResetDefaults() {
        const featureId = this.tabGroups.features;
        const feature = registry.features.get(featureId);
        if (!feature) return;
        if (feature.resetSettings) return feature.resetSettings(this.element);

        for (const key of registry.settingKeys(featureId)) {
            const config = game.settings.settings.get(`${MODULE_ID}.${featureId}.${key}`);
            if (!canEditFeatureSetting(config)) continue;
            await game.settings.set(MODULE_ID, `${featureId}.${key}`, config.default);
        }
        await this.render();
    }

    static #onExportSettings() {
        exportSettings();
    }

    /** После импорта перерисовываем окно, чтобы поля показали новые значения. */
    static async #onImportSettings() {
        const result = await importSettings();
        if (result?.applied) await this.render();
    }
}

/** Общие настройки: оптимизации ядра Foundry и диагностика, не привязанные к игровой системе. */
export class SettingsMenu extends FeaturesMenu {
    static DEFAULT_OPTIONS = {
        id: `${MODULE_ID}-settings`,
        window: {
            title: "LAZOPT.Menu.Title",
            icon: "fa-solid fa-gauge-high"
        },
        position: { width: 880, height: 680 }
    };

    static register() {
        game.settings.registerMenu(MODULE_ID, "menu", {
            name: "LAZOPT.Menu.Name",
            label: "LAZOPT.Menu.Label",
            hint: "LAZOPT.Menu.Hint",
            icon: "fa-solid fa-sliders",
            type: SettingsMenu,
            restricted: false
        });
    }

    /** @override */
    _features() {
        return registry.available("core");
    }
}
