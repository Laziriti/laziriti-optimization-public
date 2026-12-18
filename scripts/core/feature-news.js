import { MODULE_ID } from "../constants.js";
import { log } from "./logger.js";

/** Увеличивать для отметок об изменениях существующих фич и их настроек. */
export const NEWS_REVISION = 11;
export const FEATURE_NEWS = {
    imageContextMenu: { updated: 11, settings: {
        copyPathAccess: { added: 11 }, copyImageAccess: { added: 11 }, openAccess: { added: 11 }
    } },
    dnd5eBlindSkills: { added: 10 },
    tableRules: { added: 9 },
    cameraBounds: { added: 8 },
    musicSeek: { added: 7 },
    tidy5eLazyItemTabs: { added: 4, settings: { initialSize: { added: 5 }, localTheme: { added: 6 } } },
    dnd5eCompactLegendaryResistances: { added: 3, settings: { limit: { added: 3 } } },
    doorPermissions: { added: 2, settings: { players: { added: 2 } } },
    dnd5eMiddleClickEdit: { updated: 1, settings: { action: { added: 1 } } }
};

// Состав модуля на ревизии 10. Нужен один раз для переноса истории без списка знакомых фич.
const LEGACY_FEATURE_IDS = [
    "adaptiveFps", "cameraBounds", "chatImagePaste", "clearTargets", "compactSidebar", "diceTray",
    "dnd5eBlindSkills", "dnd5eCompactLegendaryResistances", "dnd5eLazySpells", "dnd5eLazyTabs",
    "dnd5eMiddleClickEdit", "dnd5ePopupPosition", "dnd5eRollShortcuts", "doorPermissions", "dragResize",
    "escCloseTop", "favoriteModules", "gmSpotlight", "hotbarWheel", "lazyChat", "lazySidebar", "musicControl",
    "musicSeek", "noAnimations", "noBlur", "perceptionThrottle", "privateMessages", "renderProfiler",
    "sceneArchive", "sceneClick", "sharedTimer", "sidebarAutofocus", "sidebarWidth", "smoothPanZoom",
    "tableRules", "taskbar", "teachingMode", "tidy5eLazyItemTabs", "tidy5eLightStyle", "tidy5eMergeRenders",
    "tokenDistance", "webpUpload", "windowLayouts"
];

const STORAGE_KEY = `${MODULE_ID}.featureNews`;
const revision = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Просмотры хранятся в браузере, как клиентские настройки, отдельно от их значений и экспорта. */
export class FeatureNews {
    #state = null;
    #storage;
    #current;
    #catalog;
    #registered;

    constructor(storage, current = NEWS_REVISION, catalog = FEATURE_NEWS) {
        this.#storage = storage;
        this.#current = current;
        this.#catalog = catalog;
    }

    initialize(featureIds) {
        if (this.#state) return;
        this.#registered = new Set(featureIds);
        let saved;
        try {
            saved = JSON.parse(this.#storage.getItem(STORAGE_KEY));
        } catch (error) {
            log.warn("Feature news: failed to read history", error);
        }
        const hasHistory = saved && Number.isSafeInteger(saved.baseline) && saved.baseline >= 0
            && saved.seen && typeof saved.seen === "object" && !Array.isArray(saved.seen);
        const seen = hasHistory ? { ...saved.seen } : {};
        const hasKnown = hasHistory && Array.isArray(saved.known);
        let known = this.#registered;
        if (hasKnown) known = saved.known;
        else if (hasHistory) known = [...LEGACY_FEATURE_IDS, ...Object.keys(seen)];
        this.#state = { baseline: hasHistory ? saved.baseline : this.#current, seen, known: new Set(known) };
        if (!hasKnown) this.#save();
    }

    status(id) {
        if (!this.#state) return { badge: null, settings: {} };
        const entry = this.#catalog[id] ?? {};
        const seen = Math.max(this.#state.baseline, revision(this.#state.seen[id]));
        const settings = Object.fromEntries(Object.entries(entry.settings ?? {}).flatMap(([key, change]) => {
            const badge = revision(change.added) > seen ? "new" : revision(change.updated) > seen ? "updated" : null;
            return badge ? [[key, badge]] : [];
        }));
        const firstAppearance = this.#registered.has(id) && !this.#state.known.has(id);
        const badge = firstAppearance || revision(entry.added) > seen ? "new"
            : revision(entry.updated) > seen || Object.keys(settings).length ? "updated" : null;
        return { badge, settings };
    }

    markViewed(id) {
        if (!this.#state || !this.status(id).badge) return;
        this.#state.known.add(id);
        this.#state.seen[id] = Math.max(this.#current, revision(this.#state.seen[id]));
        this.#save();
    }

    #save() {
        try {
            const { baseline, seen, known } = this.#state;
            this.#storage.setItem(STORAGE_KEY, JSON.stringify({ baseline, seen, known: [...known] }));
        } catch (error) {
            log.warn("Feature news: failed to save history", error);
        }
    }
}

// Обращение к localStorage отложено до init; недоступное хранилище не мешает загрузке модуля.
export const featureNews = new FeatureNews({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value)
});
