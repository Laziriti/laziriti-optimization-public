import { MODULE_ID } from "../../constants.js";
import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { STATE_HOOK } from "../../core/registry.js";

const ID = "tableRules";
const ENABLED_KEY = `${ID}.enabled`;
const JOURNAL_KEY = `${ID}.journal`;
const ICON = "fa-solid fa-book-open";
const t = key => game.i18n.localize(`${TableRules.i18nKey}.${key}`);
const selectedJournalId = () => game.settings.get(MODULE_ID, JOURNAL_KEY);

function journalChoices() {
    const journals = (game.journal?.contents ?? []).map(journal => {
        const folder = journal.folder;
        const path = folder ? [...folder.ancestors].reverse().concat(folder).map(part => part.name) : [];
        return [journal.id, [...path, journal.name].join(" / ")];
    });
    journals.sort(([, a], [, b]) => a.localeCompare(b, game.i18n.lang));

    const selected = selectedJournalId();
    if (selected && !game.journal?.has(selected)) journals.unshift([selected, t("MissingJournal")]);
    return Object.fromEntries([["", t("NoJournal")], ...journals]);
}

/** Управление мировой ссылкой доступно ГМу. */
export class TableRules extends Feature {
    static id = ID;
    static kind = "convenience";
    static section = "interface";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = ICON;

    #creating = false;

    static defineSettings() {
        return {
            journal: {
                type: new foundry.data.fields.StringField({ blank: true, choices: journalChoices }),
                scope: "world",
                default: ""
            }
        };
    }

    decorateSettings(root, refresh) {
        const panel = root.querySelector('.lazopt-tab[data-tab="tableRules"] .lazopt-params');
        if (!panel) return;

        const button = root.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "lazopt-table-rules-create";
        button.disabled = this.#creating;
        button.dataset.tooltip = `${TableRules.i18nKey}.CreateHint`;
        button.append(makeIcon(root.ownerDocument, "fa-solid fa-plus"), t("Create"));
        button.addEventListener("click", async () => {
            if (this.#creating || !game.user?.isGM) return;
            this.#creating = true;
            button.disabled = true;
            try {
                const journal = await foundry.documents.JournalEntry.createDialog({
                    name: t("Name"),
                    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
                    pages: [{ name: t("FirstPage"), type: "text" }]
                }, {}, { modal: true });
                if (journal) await game.settings.set(MODULE_ID, JOURNAL_KEY, journal.id);
            } catch (error) {
                log.error("Table rules | Journal creation", error);
                ui.notifications.error(t("CreateFailed"));
            } finally {
                this.#creating = false;
                button.disabled = false;
                if (root.isConnected) await refresh();
            }
        });
        panel.append(button);
        return () => button.remove();
    }
}

function makeIcon(doc, className) {
    const icon = doc.createElement("i");
    icon.className = className;
    icon.setAttribute("aria-hidden", "true");
    return icon;
}

/** Кнопка в каталогах всех участников с доступом к записи. */
class TableRulesShortcut extends Feature {
    static id = "tableRulesShortcut";

    #buttons = new Map();

    onEnable() {
        this.hook("renderJournalDirectory", app => this.#sync(app));
        this.hook("closeJournalDirectory", app => this.#remove(app));
        this.hook("changeSidebarTab", app => {
            if (app === ui.journal) this.#sync(app);
        });
        for (const hook of ["createJournalEntry", "updateJournalEntry", "deleteJournalEntry"]) {
            this.hook(hook, journal => {
                if (!journal.pack && journal.id === this.config.journal) this.#refresh();
            });
        }
        this.hook("updateUser", user => {
            if (user.id === game.user?.id) this.#refresh();
        });
        this.onCleanup(() => {
            for (const app of this.#buttons.keys()) this.#remove(app);
        });
        this.#refresh();
    }

    #refresh() {
        if (!ui.journal) return;
        this.#sync(ui.journal);
        if (ui.journal.popout) this.#sync(ui.journal.popout);
    }

    #remove(app) {
        this.#buttons.get(app)?.remove();
        this.#buttons.delete(app);
    }

    #sync(app) {
        const header = app.element?.querySelector(".directory-header");
        const journal = game.journal?.get(this.config.journal);
        if (!header || !journal?.visible) {
            this.#remove(app);
            return;
        }

        const current = this.#buttons.get(app);
        if (current?.parentElement === header) return;
        this.#remove(app);

        const doc = header.ownerDocument;
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "lazopt-table-rules-open";
        button.append(makeIcon(doc, ICON), t("Name"), makeIcon(doc, "fa-solid fa-chevron-right"));
        button.addEventListener("click", async () => {
            if (!this.active || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
            const currentJournal = game.journal?.get(selectedJournalId());
            if (!currentJournal?.visible) return;
            try {
                // Тот же способ открытия, что и в штатном каталоге журналов.
                await currentJournal.sheet.render(true);
            } catch (error) {
                log.error("Table rules | Open journal", error);
                ui.notifications.error(t("OpenFailed"));
            }
        });
        header.prepend(button);
        this.#buttons.set(app, button);
    }
}

const shortcut = new TableRulesShortcut();

export function installTableRules() {
    // Реестр сообщает об изменениях мировых настроек и игрокам, для которых меню фичи скрыто.
    Hooks.on(STATE_HOOK, featureId => {
        if (featureId !== ID) return;
        const journal = selectedJournalId();
        if (!game.settings.get(MODULE_ID, ENABLED_KEY) || !journal) shortcut.disable();
        else if (shortcut.config?.journal !== journal) shortcut.restart({ journal });
    });
}
