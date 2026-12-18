import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { BulkSceneEditorApp } from "./app.js";

export class BulkSceneEditor extends Feature {
    static id = "bulkSceneEditor";
    static kind = "convenience";
    static gmOnly = true;
    static icon = "fa-solid fa-pen-to-square";

    #app = null;
    #button = new SidebarButton();

    onEnable() {
        this.hook("renderSceneDirectory", (app, element) => this.#inject(element ?? app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.scenes) this.#inject(app.element);
        });
        this.#inject(ui.scenes?.element);
        this.#inject(ui.scenes?.popout?.element);
    }

    onDisable() {
        this.#button.clear();
        const app = this.#app;
        this.#app = null;
        void app?.close({ animate: false });
    }

    #inject(root) {
        this.#button.mountDirectory(root, {
            className: "lazopt-bulk-scene-editor-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Button`),
            tooltip: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => void this.open()
        });
    }

    async open() {
        if (!this.active) return;
        if (this.#app) {
            if (this.#app.rendered) {
                this.#app.bringToFront();
                void this.#app.maximize();
            }
            return;
        }
        let app;
        try {
            app = new BulkSceneEditorApp();
            this.#app = app;
            app.addEventListener("close", () => {
                if (this.#app === app) this.#app = null;
            }, { once: true });
            await app.render({ force: true });
            if (this.#app !== app) await app.close({ animate: false });
        } catch (error) {
            if (this.#app === app) this.#app = null;
            console.error("Laziriti Optimization | Bulk scene editor", error);
        }
    }
}
