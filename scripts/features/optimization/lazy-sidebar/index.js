import { Feature } from "../../../core/feature.js";
import { createLazySidebar } from "./engine.js";

/** Вкладки сайдбара v14, которые можно исключить из оптимизации. */
const TAB_CHOICES = [
    "chat", "combat", "scenes", "actors", "items", "journal",
    "tables", "cards", "macros", "playlists", "compendium", "settings"
];

/**
 * Lazy Sidebar — выгрузка DOM неактивных вкладок, свёрнутых папок
 * и скрытых результатов поиска.
 */
export class LazySidebar extends Feature {
    static id = "lazySidebar";
    static section = "interface";
    static icon = "fa-solid fa-table-columns";

    static defineSettings() {
        const { BooleanField, NumberField, SetField, StringField } = foundry.data.fields;

        const choices = Object.fromEntries(TAB_CHOICES.map(id =>
            [id, `LAZOPT.Features.lazySidebar.Tabs.${id}`]
        ));

        const number = (group, initial, min, max, step) => ({
            type: new NumberField({
                required: true, nullable: false, integer: true, min, max, step, initial
            }),
            default: initial,
            group
        });

        const bool = (group, initial) => ({
            type: new BooleanField({ initial }),
            default: initial,
            group
        });

        return {
            excludeTabs: {
                type: new SetField(new StringField({ choices })),
                default: ["chat"],
                group: "tabs"
            },
            unloadTabs: bool("unload", true),
            unloadFolders: bool("unload", true),
            minTabElements: number("unload", 300, 0, 5000, 50),
            optimizeSearch: bool("search", true),
            searchDelay: number("search", 200, 0, 2000, 50),
            optimizePlaylists: bool("playlists", true),
            interval: number("advanced", 12000, 2000, 120000, 1000)
        };
    }

    #engine = null;

    onEnable(config) {
        this.#engine = createLazySidebar({
            ...config,
            excludeTabs: Array.from(config.excludeTabs ?? [])
        });
    }

    onDisable() {
        this.#engine?.destroy();
        this.#engine = null;
    }
}
