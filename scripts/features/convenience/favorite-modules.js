import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const STAR = "★";

/**
 * Избранные модули в окне «Настройки игры».
 *
 * Модули, отмеченные в настройках этой фичи, поднимаются в списке категорий окна настроек
 * сразу под Foundry и системой (остальные модули — ниже, как раньше), а к названию
 * добавляется звёздочка. Выбирать можно из активных модулей.
 *
 * Фича не трогает вёрстку окна, а меняет данные, из которых оно строится:
 *   — `_prepareCategoryData` — к названию избранных добавляется «★»;
 *   — `_sortCategories` — компаратор: избранные модули идут перед остальными модулями,
 *     но после категорий, не являющихся модулями (ядро, система);
 *   — `_onRender` — звёздочка в названии вкладки оборачивается в span для цвета;
 *   — `_prepareContext` — порядок вкладок ядро строит один раз и кэширует в `static TABS`
 *     до перезагрузки страницы, поэтому при каждой отрисовке просим собрать вкладки заново.
 *
 * Допущения, которые нужно сверить с исходниками v14 (client/applications/settings/settings-config.mjs):
 *   — id категории модуля совпадает с id модуля;
 *   — `_sortCategories(a, b)` — компаратор двух категорий `{ id, label, entries }`.
 * Если допущения не выполняются, фича ничего не ломает: порядок и названия остаются прежними.
 */
export class FavoriteModules extends Feature {
    static id = "favoriteModules";
    static section = "interface";
    static icon = "fa-solid fa-star";
    static kind = "convenience";

    static defineSettings() {
        const { SetField, StringField } = foundry.data.fields;

        // Список строится при регистрации настроек: модули, включённые в мире, уже известны.
        // Scope "user": набор зависит от модулей мира, а клиентское хранилище общее для всех миров браузера.
        const modules = (game.modules ? Array.from(game.modules.values()) : [])
            .filter(module => module.active)
            .toSorted((a, b) => String(a.title).localeCompare(String(b.title)));

        const choices = Object.fromEntries(modules.map(module => [module.id, module.title ?? module.id]));

        return {
            modules: {
                type: new SetField(new StringField({ choices })),
                default: [],
                scope: "user"
            }
        };
    }

    onEnable() {
        const SettingsConfig = foundry.applications.settings?.SettingsConfig;
        if (!SettingsConfig) throw new Error("SettingsConfig not found");

        const feature = this;
        const proto = SettingsConfig.prototype;

        if (typeof proto._prepareCategoryData === "function") {
            this.patch(proto, "_prepareCategoryData", original => async function(...args) {
                const categories = await original.apply(this, args);
                return feature.#markFavorites(categories);
            });
        }

        if (typeof proto._prepareContext === "function") {
            this.patch(proto, "_prepareContext", original => function(options, ...rest) {
                return original.call(this, { ...options, resetTabs: true }, ...rest);
            });
            // После выключения фичи кэш вкладок хранит наш порядок — сбрасываем, ядро соберёт свой.
            this.onCleanup(() => { SettingsConfig.TABS = {}; });
        }

        if (typeof proto._onRender === "function") {
            this.patch(proto, "_onRender", original => async function(...args) {
                const result = await original.apply(this, args);
                feature.#colorStars(this.element);
                return result;
            });
        }

        if (typeof proto._sortCategories === "function") {
            this.patch(proto, "_sortCategories", original => function(a, b, ...rest) {
                return feature.#compare(original, this, a, b, rest);
            });
        } else {
            log.warn("favoriteModules: SettingsConfig#_sortCategories not found, favorites will not be moved up");
        }
    }

    /* ---------------------------------------------------- */

    #isFavorite(category) {
        return Boolean(category?.id) && this.config.modules.has(category.id);
    }

    /** Добавить звёздочку к названию избранных (один раз). */
    #markFavorites(categories) {
        if (!categories || (typeof categories !== "object")) return categories;

        for (const category of Object.values(categories)) {
            if (!this.#isFavorite(category) || (typeof category.label !== "string")) continue;
            if (category.label.startsWith(STAR)) continue;
            category.label = `${STAR} ${category.label}`;
        }
        return categories;
    }

    /** Звёздочку в названии вкладки выделяем цветом (заголовок вкладки ядро выводит текстом, без HTML). */
    #colorStars(root) {
        for (const label of root?.querySelectorAll("nav.tabs > button[data-tab] > span:first-child") ?? []) {
            const text = label.textContent;
            if (!text.startsWith(STAR) || label.querySelector(".lazopt-star")) continue;

            const star = document.createElement("span");
            star.className = "lazopt-star";
            star.textContent = STAR;
            label.replaceChildren(star, text.slice(STAR.length));
        }
    }

    /** Избранные модули — перед остальными модулями, но после категорий-не-модулей (ядро, система). */
    #compare(original, context, a, b, rest) {
        const fallback = () => original.call(context, a, b, ...rest);
        if (!a || !b || (typeof a !== "object") || (typeof b !== "object")) return fallback();

        const favoriteA = this.#isFavorite(a);
        const favoriteB = this.#isFavorite(b);
        if (favoriteA === favoriteB) return fallback();

        const [favorite, other] = favoriteA ? [a, b] : [b, a];
        // Категория не из модулей (ядро, система) остаётся выше избранных — порядок решает исходный компаратор.
        if (!game.modules.has(other.id)) return fallback();

        return (favorite === a) ? -1 : 1;
    }
}
