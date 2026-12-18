import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { MODULE_ID } from "../../constants.js";

const I18N = "LAZOPT.Features.imageContextMenu";
const ACCESS_KEYS = ["copyPathAccess", "copyImageAccess", "openAccess"];

export class ImageContextMenu extends Feature {
    static id = "imageContextMenu";
    static kind = "convenience";
    static section = "windows";
    static icon = "fa-solid fa-image";
    static gmOnly = true;
    static shared = true;
    static enabledScope = "user";

    static defineSettings() {
        const { BooleanField, StringField } = foundry.data.fields;
        const choices = { off: `${I18N}.Access.Off`, gm: `${I18N}.Access.GM`, all: `${I18N}.Access.All` };
        const access = initial => ({
            type: new StringField({ required: true, nullable: false, blank: false, choices, initial }),
            scope: "world", default: initial
        });
        // Ранее путь и просмотр были доступны игрокам, только если ГМ включил общее меню.
        const legacy = game.settings.storage?.get("world")?.getItem(`${MODULE_ID}.${this.id}.shared`);
        const existingAccess = legacy === true || legacy === "true" ? "all" : "gm";
        return {
            shiftOnly: { type: new BooleanField(), scope: "world", default: true },
            copyPathAccess: access(existingAccess),
            copyImageAccess: access("gm"),
            openAccess: access(existingAccess)
        };
    }

    static isShared() {
        return ACCESS_KEYS.some(key => game.settings.get(MODULE_ID, `${this.id}.${key}`) === "all");
    }

    #documents = new Map();
    #menu;

    onEnable({ shiftOnly }) {
        this.#listen(document, shiftOnly);
        for (const { window } of foundry.applications.detached.windows.values()) {
            this.#listen(window.document, shiftOnly);
        }
        this.hook("openDetachedWindow", (_id, view) => this.#listen(view.document, shiftOnly));
        this.hook("closeDetachedWindow", (_id, view) => {
            const entry = this.#documents.get(view);
            if (!entry) return;
            entry.controller.abort();
            this.#documents.delete(view);
            if (this.#menu?.element?.ownerDocument === entry.doc) this.#closeMenu();
        });
    }

    onDisable() {
        for (const { controller } of this.#documents.values()) controller.abort();
        this.#documents.clear();
        this.#closeMenu();
    }

    #listen(doc, shiftOnly) {
        const view = doc.defaultView;
        if (this.#documents.has(view)) return;
        const controller = new AbortController();
        this.#documents.set(view, { doc, controller });
        const { signal } = controller;

        // Shift явно запрашивает действия с картинкой, даже если у строки есть своё меню.
        doc.addEventListener("contextmenu", event => {
            if (event.shiftKey) this.#onContext(event);
        }, { capture: true, signal });
        if (!shiftOnly) {
            // Проверяем вложенные меню после всплытия, до общего preventDefault ядра на document.
            doc.body.addEventListener("contextmenu", event => {
                if (!event.shiftKey) this.#onContext(event);
            }, { signal });
        }
    }

    #onContext(event) {
        if (event.defaultPrevented) return;
        const image = event.composedPath()[0];
        if (image?.localName !== "img") return;
        const imageURL = image.currentSrc || (image.getAttribute("src")?.trim() && image.src);
        if (!/^(https?:|blob:|data:image\/)/i.test(imageURL ?? "")) return;

        const origin = window.location.origin;
        let src = imageURL;
        // Путь к файлу Foundry должен разрешаться на адресе клиента каждого игрока.
        if (src.startsWith(`${origin}/`)) {
            src = src.slice(origin.length);
            // Начальное // браузер прочитает как адрес другого сервера.
            if (src.startsWith("//")) src = `/.${src}`;
        }

        const allowed = access => access === "all" || (access === "gm" && game.user.isGM);
        const actions = [];
        if (allowed(this.config.openAccess)) actions.push({
            label: `${I18N}.Open`, icon: "fa-solid fa-image", onClick: () => this.#openImage(image, src)
        });
        if (allowed(this.config.copyImageAccess)) actions.push({
            label: `${I18N}.CopyImage`, icon: "fa-solid fa-copy", onClick: () => this.#copyImage(image, imageURL)
        });
        if (allowed(this.config.copyPathAccess)) actions.push({
            label: `${I18N}.Copy`, icon: "fa-solid fa-link", onClick: () => this.#copy(src)
        });
        if (!actions.length) return;

        event.preventDefault();
        event.stopPropagation();
        this.#openMenu(event, image, actions).catch(error => log.error("Image context menu", error));
    }

    async #openMenu(event, image, actions) {
        this.#closeMenu();
        const doc = image.ownerDocument;
        const { ContextMenu } = foundry.applications.ux;
        const menu = new ContextMenu.implementation(doc.createElement("div"), "img", actions, {
            fixed: true,
            jQuery: false,
            onClose: () => {
                image.classList.remove("context");
                if (this.#menu === menu) this.#menu = null;
            }
        });
        this.#menu = menu;
        const prior = ui.context;
        try {
            if (prior?.element?.isConnected) await prior.close({ animate: false });
            if (this.#menu !== menu) return;
            await menu.render(image, { event, animate: false });
            if (this.#menu === menu && menu.element?.isConnected && image.isConnected
                && (!ui.context || ui.context === prior)) {
                ui.context = menu;
            }
        } finally {
            if (ui.context !== menu) {
                if (this.#menu === menu) this.#menu = null;
                if (menu.element?.isConnected) await menu.close({ animate: false });
            }
        }
    }

    #closeMenu() {
        const menu = this.#menu;
        this.#menu = null;
        if (menu?.element?.isConnected) {
            menu.close({ animate: false }).catch(error => log.error("Image context menu", error));
        }
    }

    async #copy(src) {
        try {
            await game.clipboard.copyPlainText(src);
            ui.notifications.info(`${I18N}.Copied`, { localize: true });
        } catch (error) {
            log.error("Image URL", error);
            ui.notifications.error(`${I18N}.CopyFailed`, { localize: true });
        }
    }

    async #copyImage(image, src) {
        const view = image.ownerDocument.defaultView;
        if (!view.navigator.clipboard?.write || !view.ClipboardItem) {
            ui.notifications.warn(`${I18N}.ClipboardUnavailable`, { localize: true });
            return;
        }
        try {
            // Начинаем запись в обработчике клика, пока действует пользовательский жест.
            const png = imageAsPng(image, src);
            // Сразу подписываемся на ошибку PNG, даже если ClipboardItem отклонит аргумент.
            await Promise.all([png, new Promise(resolve => {
                const item = new view.ClipboardItem({ "image/png": png });
                resolve(view.navigator.clipboard.write([item]));
            })]);
            ui.notifications.info(`${I18N}.ImageCopied`, { localize: true });
        } catch (error) {
            log.error("Copy image", error);
            ui.notifications.error(`${I18N}.CopyImageFailed`, { localize: true });
        }
    }

    #openImage(image, src) {
        const title = image.title || image.alt || game.i18n.localize(`${I18N}.Preview`);
        const view = image.ownerDocument.defaultView;
        const windowId = view && view !== window ? view.id : undefined;
        new foundry.applications.apps.ImagePopout({ src, window: { title } })
            .render({ force: true, window: { windowId } })
            .catch(error => log.error("Image popout", error));
    }
}

async function imageAsPng(image, src) {
    const doc = image.ownerDocument;
    let source = image;
    const needsCors = /^https?:/i.test(src) && new URL(src).origin !== window.location.origin && image.crossOrigin === null;
    if (needsCors || (image.currentSrc || image.src) !== src) {
        source = doc.createElement("img");
        source.crossOrigin = image.crossOrigin ?? "anonymous";
        source.referrerPolicy = image.referrerPolicy;
        source.src = src;
    }
    await source.decode();
    const canvas = doc.createElement("canvas");
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    canvas.getContext("2d").drawImage(source, 0, 0);
    return new Promise((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png"
    ));
}
