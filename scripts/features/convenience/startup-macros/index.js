import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { StartupMacrosApp } from "./app.js";
import { FEATURE_ID } from "./runtime.js";

export class StartupMacros extends Feature {
    static id = FEATURE_ID;
    static kind = "convenience";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-play";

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
        void this.#app?.close({ animate: false });
        this.#app = null;
    }

    async open() {
        if (!this.active || !game.user.isGM) return;
        this.#app ??= new StartupMacrosApp();
        const app = this.#app;
        if (!app.rendered) return app.render({ force: true });
        await app.maximize();
        if (app.rendered) app.bringToFront();
        return app;
    }

    #mount(root) {
        this.#button.mountDirectory(root, {
            className: "lazopt-startup-macros-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => void this.open()
        });
    }
}
