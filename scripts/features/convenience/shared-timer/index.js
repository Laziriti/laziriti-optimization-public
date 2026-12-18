import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { TimerApp } from "./app.js";
import { syncTimer } from "./runtime.js";

export class SharedTimer extends Feature {
    static id = "sharedTimer";
    static kind = "convenience";
    static section = "interface";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-hourglass-half";
    #app = null;
    #button = new SidebarButton();

    onEnable() {
        syncTimer();
        this.hook("renderSettings", app => this.#inject(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.settings) this.#inject(app.element);
        });
        this.#inject(ui.settings?.element);
        this.#inject(ui.settings?.popout?.element);
        this.onCleanup(() => {
            void this.#app?.close();
            this.#app = null;
            this.#button.clear();
        });
    }

    async open() {
        if (!this.active || !game.user.isGM) return;
        this.#app ??= new TimerApp();
        const app = this.#app;
        if (!app.rendered) return app.render({ force: true });
        await app.maximize();
        if (app.rendered) app.bringToFront();
        return app;
    }

    #inject(root) {
        this.#button.mountSettings(root, {
            className: "lazopt-timer-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => this.open()
        });
    }
}
