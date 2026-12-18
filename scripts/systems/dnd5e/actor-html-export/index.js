import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { registry } from "../../../core/registry.js";
import { escapeHTML } from "../../../utils/html.js";
import { buildActorHtml } from "./html.js";
import { DEFAULT_LINK_OPTIONS } from "./references.js";

const ID = "dnd5eActorHtmlExport";
const I18N = `LAZOPT.Features.${ID}`;
const LABEL = `${I18N}.Export`;
const ICON = "fa-solid fa-file-export";
const DOWNLOAD_CLASS = "lazopt-actor-html-download";
const DOWNLOAD_LINK_LIFETIME = 30_000;

function canExport(actor) {
    return actor?.documentName === "Actor" && actor.type === "character" && actor.isOwner;
}

export class Dnd5eActorHtmlExport extends Feature {
    static id = ID;
    static systems = ["dnd5e"];
    static kind = "convenience";
    static icon = ICON;

    static defineSettings() {
        const { BooleanField, NumberField } = foundry.data.fields;
        const { processLinks, linkDepth, maxLinksPerElement } = DEFAULT_LINK_OPTIONS;
        return {
            processLinks: { type: new BooleanField({ initial: processLinks }), default: processLinks },
            linkDepth: {
                type: new NumberField({ required: true, nullable: false, integer: true, min: 1, step: 1, initial: linkDepth }),
                default: linkDepth
            },
            maxLinksPerElement: {
                type: new NumberField({ required: true, nullable: false, integer: true, min: 1, step: 1, initial: maxLinksPerElement }),
                default: maxLinksPerElement
            }
        };
    }

    #exports = new Map();
    #downloads = new Map();

    onEnable() {
        // Foundry открывает любые ссылки из уведомлений через window.open, теряя атрибут download.
        this.listen(document, "click", event => {
            if (event.target.closest?.(`a.${DOWNLOAD_CLASS}[download]`)) event.stopPropagation();
        }, { capture: true });
        this.hook("getHeaderControlsActorSheetV2", (sheet, controls) => {
            if (!canExport(sheet.actor)) return;
            controls.push({
                label: LABEL, icon: ICON,
                visible: () => this.active && canExport(sheet.actor),
                onClick: event => this.save(sheet.actor, event?.target?.ownerDocument)
            });
        });
    }

    onDisable() {
        for (const controller of this.#exports.values()) controller.abort();
        this.#exports.clear();
        for (const dispose of this.#downloads.values()) dispose();
    }

    async save(actor, sourceDocument = document) {
        if (!this.active || !canExport(actor) || this.#exports.has(actor.uuid)) return;
        const controller = new AbortController();
        this.#exports.set(actor.uuid, controller);
        const date = new Date();
        let status;
        try {
            status = ui.notifications.info(`${I18N}.Preparing`, { localize: true, permanent: true });
            const { html, missingImages, referencesTimedOut } = await buildActorHtml(actor, date, controller.signal, this.config);
            if (controller.signal.aborted || !canExport(actor)) return;
            const name = actor.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").trim().slice(0, 100) || "character";
            const filename = `${name}-${date.toISOString().slice(0, 10)}.html`;
            status.remove();
            status = null;
            this.#download(actor.uuid, html, filename, sourceDocument);
            if (missingImages) ui.notifications.warn(`${I18N}.MissingImages`, { format: { count: missingImages } });
            if (referencesTimedOut) ui.notifications.warn(`${I18N}.ReferencesTimedOut`, { localize: true });
        } catch (error) {
            if (controller.signal.aborted) return;
            log.error("Actor HTML export failed", error);
            ui.notifications.error(game.i18n.localize(`${I18N}.Error`));
        } finally {
            status?.remove();
            if (this.#exports.get(actor.uuid) === controller) this.#exports.delete(actor.uuid);
        }
    }

    #download(actorId, html, filename, sourceDocument) {
        this.#downloads.get(actorId)?.();
        const doc = sourceDocument.defaultView && !sourceDocument.defaultView.closed ? sourceDocument : document;
        // Браузер получает файл для скачивания. Формат листа задают содержимое и расширение .html.
        const url = URL.createObjectURL(new Blob([html], { type: "application/octet-stream" }));
        const link = doc.createElement("a");
        link.className = DOWNLOAD_CLASS;
        link.href = url;
        link.download = filename;
        link.target = "_self";
        link.rel = "noopener";
        link.textContent = game.i18n.localize(`${I18N}.Download`);
        let notification;
        const timer = setTimeout(dispose, DOWNLOAD_LINK_LIFETIME);
        const downloads = this.#downloads;
        downloads.set(actorId, dispose);

        function dispose() {
            clearTimeout(timer);
            notification?.remove();
            URL.revokeObjectURL(url);
            downloads.delete(actorId);
        }

        try {
            // Ссылка в уведомлении даёт повторный клик, если браузер заблокировал автоскачивание.
            notification = ui.notifications.info(
                `${escapeHTML(game.i18n.localize(`${I18N}.Ready`))} ${link.outerHTML}`,
                { clean: false, permanent: true }
            );
            link.hidden = true;
            link.addEventListener("click", event => event.stopPropagation(), { once: true });
            doc.body.append(link);
            link.click();
        } finally {
            link.remove();
        }
    }
}

export function installActorHtmlExport() {
    if (!Dnd5eActorHtmlExport.isSupported()) return;
    // Каталог собирает меню при первом рендере. Условие проверяется при каждом открытии меню.
    Hooks.on("getActorContextOptions", (directory, entries) => {
        const getActor = row => directory.collection?.get(row.closest("[data-entry-id]")?.dataset.entryId);
        const feature = registry.features.get(ID);
        entries.push({
            label: LABEL, icon: ICON,
            visible: row => feature?.active && canExport(getActor(row)),
            onClick: (_event, row) => feature?.save(getActor(row), row.ownerDocument)
        });
    });
}
