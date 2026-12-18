import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { MacroSetsApp } from "./app.js";
import { canBuild, t } from "./model.js";

export class MacroSets extends Feature {
    static id = "macroSets";
    static kind = "convenience";
    static icon = "fa-solid fa-layer-group";

    #app;
    #button = new SidebarButton();

    onEnable() {
        this.hook("renderMacroDirectory", app => this.#mount(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.macros) this.#mount(app.element);
        });
        this.#mount(ui.macros?.element);
        this.#mount(ui.macros?.popout?.element);
    }

    onDisable() {
        this.#button.clear();
        const app = this.#app;
        this.#app = null;
        void app?.close({ animate: false });
    }

    #mount(root) {
        if (!root || !canBuild()) return;
        this.#button.mountDirectory(root, {
            className: "lazopt-macro-sets-open",
            icon: this.constructor.icon,
            label: t("Button"),
            onClick: () => void this.#open()
        });
    }

    async #open() {
        if (!this.active || !canBuild()) return;
        if (this.#app) {
            if (this.#app.rendered) {
                this.#app.bringToFront();
                void this.#app.maximize();
            }
            return;
        }
        let app;
        try {
            app = new MacroSetsApp();
            this.#app = app;
            app.addEventListener("close", () => {
                if (this.#app === app) this.#app = null;
            }, { once: true });
            await app.render({ force: true });
            if (this.#app !== app) await app.close({ animate: false });
        } catch (error) {
            if (this.#app === app) this.#app = null;
            void app?.close({ animate: false });
            log.error("macroSets", error);
            if (this.active) ui.notifications.error(t("OpenError"));
        }
    }
}
