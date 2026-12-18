import { MODULE_ID } from "../constants.js";
import { registry } from "./registry.js";
import { FeaturesMenu, MENU_PARTS } from "./settings-menu.js";
import { SYSTEM_ICONS, knownSystems } from "../systems/index.js";

const DEFAULT_SYSTEM_ICON = "fa-solid fa-dice-d20";

/**
 * Окно «Системные оптимизации»: сверху выбор игровой системы, слева — оптимизации
 * выбранной системы (и модулей поверх неё, например Tidy 5e), справа — их настройки.
 *
 * Настраивать можно только систему текущего мира: фичи других систем не регистрируются,
 * у них нет настроек. Такие системы показаны приглушёнными — видно, что модуль умеет больше.
 */
export class SystemSettingsMenu extends FeaturesMenu {
    static DEFAULT_OPTIONS = {
        id: `${MODULE_ID}-systems`,
        window: {
            title: "LAZOPT.SystemMenu.Title",
            icon: "fa-solid fa-puzzle-piece"
        },
        position: { width: 920, height: 700 },
        actions: {
            selectSystem: SystemSettingsMenu.#onSelectSystem
        }
    };

    static PARTS = {
        systems: {
            template: `modules/${MODULE_ID}/templates/system-picker.hbs`
        },
        ...MENU_PARTS
    };

    /** Кнопка в настройках модуля — только если в модуле есть системные фичи, подходящие этому миру. */
    static register() {
        const hasSystemFeatures = [...registry.features.values()].some(feature => feature.constructor.isSystemSpecific);
        if (!hasSystemFeatures) return;

        game.settings.registerMenu(MODULE_ID, "systemMenu", {
            name: "LAZOPT.SystemMenu.Name",
            label: "LAZOPT.SystemMenu.Label",
            hint: "LAZOPT.SystemMenu.Hint",
            icon: "fa-solid fa-puzzle-piece",
            type: SystemSettingsMenu,
            restricted: false
        });
    }

    #systemId = SystemSettingsMenu.#defaultSystem();

    static #defaultSystem() {
        const systems = knownSystems();
        return systems.includes(game.system.id) ? game.system.id : (systems[0] ?? null);
    }

    /* ---------------------------------------------------- */

    /** @override */
    _features() {
        return this.#systemFeatures(this.#systemId);
    }

    #systemFeatures(systemId) {
        return registry.available("system").filter(feature => feature.constructor.systems.includes(systemId));
    }

    /** @override */
    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        context.systems = knownSystems().map(id => {
            const unavailable = (id !== game.system.id);
            const features = this.#systemFeatures(id);

            return {
                id,
                label: game.i18n.has(`LAZOPT.Systems.${id}`) ? game.i18n.localize(`LAZOPT.Systems.${id}`) : id,
                icon: SYSTEM_ICONS[id] ?? DEFAULT_SYSTEM_ICON,
                selected: id === this.#systemId,
                current: !unavailable,
                unavailable,
                total: features.length,
                active: features.filter(feature => feature.active).length
            };
        });
        return context;
    }

    /** @override */
    _onStateChanged() {
        // Счётчик «включено/всего» на кнопках систем.
        for (const id of knownSystems()) {
            const counter = this.element?.querySelector(`.lazopt-system[data-system="${id}"] .lazopt-system-count`);
            if (!counter) continue;

            const features = this.#systemFeatures(id);
            counter.textContent = `${features.filter(feature => feature.active).length}/${features.length}`;
        }
    }

    /* ---------------------------------------------------- */

    static async #onSelectSystem(_event, target) {
        const id = target.dataset.system;
        if ((id === this.#systemId) || (id !== game.system.id)) return;

        this.#systemId = id;
        // Вкладки другой системы — открытая прежде вкладка теряет смысл.
        this.tabGroups.features = null;
        await this.render();
    }
}
