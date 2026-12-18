import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { CardDeckImportApp, canImportDeck, t } from "./app.js";

export class CardDeckImport extends Feature {
    static id = "cardDeckImport";
    static kind = "convenience";
    static gmOnly = true;
    static icon = "fa-solid fa-images";

    #app;
    #button = new SidebarButton();

    onEnable() {
        this.hook("renderCardsDirectory", app => this.#inject(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.cards) this.#inject(app.element);
        });
        this.#inject(ui.cards?.element);
        this.#inject(ui.cards?.popout?.element);
    }

    onDisable() {
        this.#button.clear();
        const app = this.#app;
        this.#app = null;
        void app?.close({ animate: false });
    }

    #inject(root) {
        if (!root || !canImportDeck()) return;
        this.#button.mountDirectory(root, {
            className: "lazopt-card-deck-import-open",
            icon: this.constructor.icon,
            label: t("Button"),
            onClick: () => void this.open()
        });
    }

    async open() {
        if (!this.active || !canImportDeck()) return;
        if (this.#app) {
            if (this.#app.rendered) {
                this.#app.bringToFront();
                void this.#app.maximize();
            }
            return;
        }
        let app;
        try {
            app = new CardDeckImportApp();
            this.#app = app;
            app.addEventListener("close", () => {
                if (this.#app === app) this.#app = null;
            }, { once: true });
            await app.render({ force: true });
            if (this.#app !== app) await app.close({ animate: false });
        } catch (error) {
            if (this.#app === app) this.#app = null;
            log.error("cardDeckImport", error);
            ui.notifications.error(t("OpenError"));
        }
    }
}
