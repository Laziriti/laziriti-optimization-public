import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { MODULE_ID } from "../../../constants.js";
import { DOCUMENT_TYPES, typeLabel } from "./search.js";
import { SearchPanel } from "./panel.js";

const TYPES = [...DOCUMENT_TYPES, "Compendium", "Setting"];
const PLAYER_ACCESS_KEY = "globalSearch.allowPlayers";

export class GlobalSearch extends Feature {
    static id = "globalSearch";
    static section = "interface";
    static kind = "convenience";
    static icon = "fa-solid fa-magnifying-glass";

    static defineSettings() {
        const { BooleanField, SetField, StringField } = foundry.data.fields;
        return {
            allowPlayers: { type: new BooleanField(), default: false, scope: "world" },
            types: {
                type: new SetField(new StringField({
                    choices: () => Object.fromEntries(TYPES.map(type => [type, typeLabel(type)]))
                })),
                default: TYPES
            },
            searchWorld: { type: new BooleanField(), default: true },
            searchPacks: { type: new BooleanField(), default: true },
            showImages: { type: new BooleanField(), default: true },
            showIcons: { type: new BooleanField(), default: true },
            excludedPacks: {
                type: new SetField(new StringField({
                    choices: () => Object.fromEntries(Array.from(game.packs)
                        .filter(pack => pack.visible)
                        .sort((a, b) => a.title.localeCompare(b.title, game.i18n.lang))
                        .map(pack => [pack.collection, `${pack.title} (${pack.collection})`]))
                })),
                default: [],
                scope: "user"
            }
        };
    }

    static isAvailable() {
        if (game.user?.isGM) return true;
        const setting = game.settings.get(MODULE_ID, PLAYER_ACCESS_KEY, { document: true });
        // SETTINGS_MODIFY может быть выдано игроку. Доступ должен подтвердить ГМ.
        return setting.value === true && Boolean(game.users.get(setting._stats?.lastModifiedBy)?.isGM);
    }

    #panel;

    open() {
        if (!this.active || !GlobalSearch.isAvailable()) return false;
        this.#panel ??= new SearchPanel(this.config);
        void this.#panel.open().catch(error => log.error("globalSearch: ошибка открытия панели", error));
        return true;
    }

    onDisable() {
        void this.#panel?.dispose().catch(error => log.error("globalSearch: ошибка закрытия панели", error));
        this.#panel = null;
    }
}
