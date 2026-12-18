import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { CompendiumPermissionsApp } from "./app.js";

export class CompendiumPermissions extends Feature {
    static id = "compendiumPermissions";
    static kind = "convenience";
    static section = "interface";
    static gmOnly = true;
    static icon = "fa-solid fa-user-lock";

    #app;
    #button = new SidebarButton();

    onEnable() {
        const mount = root => this.#button.mountDirectory(root, {
            className: "lazopt-compendium-permissions-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => void this.open().catch(error => log.error("compendiumPermissions: ошибка открытия", error))
        });

        this.hook("renderCompendiumDirectory", (app, element) => {
            mount(element ?? app.element);
            this.#app?.refresh();
        });
        this.hook("changeSidebarTab", app => {
            if (app === ui.compendium) mount(app.element);
        });
        for (const action of ["create", "update", "delete"]) {
            this.hook(`${action}User`, () => this.#app?.refresh());
        }
        mount(ui.compendium?.element);
        mount(ui.compendium?.popout?.element);
    }

    onDisable() {
        this.#button.clear();
        void this.#app?.close({ animate: false });
        this.#app = null;
    }

    async open() {
        if (!this.active || !game.user.isGM) return;
        this.#app ??= new CompendiumPermissionsApp();
        if (!this.#app.rendered) return this.#app.render({ force: true });
        await this.#app.maximize();
        this.#app?.bringToFront();
    }
}
