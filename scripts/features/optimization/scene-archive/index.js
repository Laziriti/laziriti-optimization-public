import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { SceneArchiveApp } from "./app.js";
import { settings } from "./util.js";

/**
 * Холодный архив сцен — компендиумы сцен модулей превращаются в JSON-файлы в Data.
 *
 * Сцены, которые нужны раз в неделю, не требуют ни активного модуля, ни долгой
 * загрузки его компендиумов при каждом запуске мира: архив читается из файлов,
 * а нужные сцены импортируются в мир по запросу. Изображения по-прежнему берутся
 * из установленного модуля (его можно держать деактивированным).
 */
export class SceneArchive extends Feature {
    static id = "sceneArchive";
    static section = "assets";
    static icon = "fa-solid fa-snowflake";
    // Файлы архива пишет и читает только ГМ.
    static gmOnly = true;

    #button = new SidebarButton();

    static defineSettings() {
        const { BooleanField, StringField } = foundry.data.fields;
        return {
            archiveRoot: {
                type: new StringField({ required: true, blank: false, nullable: false, initial: "scene-json-archives" }),
                default: "scene-json-archives"
            },
            sidebarButton: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    onEnable(config) {
        settings.archiveRoot = String(config.archiveRoot).trim().replace(/^\/+|\/+$/g, "")
            || "scene-json-archives";

        this.onCleanup(() => SceneArchiveApp.dispose());

        if (!config.sidebarButton) return;

        this.onCleanup(() => this.#button.clear());
        this.hook("renderSceneDirectory", app => this.#inject(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.scenes) requestAnimationFrame(() => this.#inject(app.element));
        });

        this.#inject(ui.scenes?.element);
        this.#inject(ui.scenes?.popout?.element);
    }

    /** Открыть окно архива. */
    open() {
        if (!this.active) return;
        SceneArchiveApp.show();
    }

    #inject(root) {
        if (!this.config?.sidebarButton) return;
        this.#button.mountDirectory(root, {
            className: "lazopt-sa-open",
            icon: this.constructor.icon,
            label: game.i18n.localize("LAZOPT.Features.sceneArchive.Button"),
            tooltip: game.i18n.localize("LAZOPT.Features.sceneArchive.Name"),
            onClick: () => this.open()
        });
    }
}
