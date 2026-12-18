import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const TABS_I18N = "LAZOPT.Features.lazySidebar.Tabs";

/** Вкладки, где есть поле поиска (для списка исключений в настройках). */
const SEARCH_TABS = ["scenes", "actors", "items", "journal", "tables", "cards", "macros", "playlists", "compendium"];

const SEARCH_SELECTOR = 'input[type="search"]';
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** После включения хуки смены вкладки первые секунды игнорируются: ядро само активирует вкладку при загрузке мира. */
const GRACE_MS = 3000;
const RETRY_DELAY = 80;
const MAX_ATTEMPTS = 3;

/**
 * Автофокус поиска в сайдбаре.
 *
 * При открытии вкладки сайдбара или разворачивании свёрнутого сайдбара фокус
 * ставится в поле поиска активной вкладки — если оно там есть (сцены, персонажи,
 * предметы…). В чате и настройках поля поиска нет, там ничего не происходит.
 *
 * Фокус не отбирается у другого поля ввода, в котором пользователь уже печатает.
 *
 * NB: пока фокус в поле поиска, горячие клавиши Foundry (WASD и т. п.) не срабатывают —
 * это поведение ядра для любых полей ввода.
 */
export class SidebarAutofocus extends Feature {
    static id = "sidebarAutofocus";
    static section = "interface";
    static icon = "fa-solid fa-magnifying-glass";
    static kind = "convenience";

    static defineSettings() {
        const { BooleanField, SetField, StringField } = foundry.data.fields;

        const choices = Object.fromEntries(SEARCH_TABS.map(id => [id, `${TABS_I18N}.${id}`]));
        const bool = initial => ({ type: new BooleanField({ initial }), default: initial });

        return {
            onTabChange: bool(true),
            onExpand: bool(true),
            selectText: bool(true),
            excludeTabs: {
                type: new SetField(new StringField({ choices })),
                default: []
            }
        };
    }

    #enabledAt = 0;
    #raf = 0;
    #timer = 0;

    onEnable() {
        this.#enabledAt = performance.now();

        // Хуки ядра v13+; имена сверить с исходниками v14 (client/applications/sidebar/sidebar.mjs).
        this.hook("changeSidebarTab", tab => {
            if (this.config.onTabChange) this.#schedule(tab?.tabName ?? tab?.id);
        });
        this.hook("collapseSidebar", (_sidebar, collapsed) => {
            if (!collapsed && this.config.onExpand) this.#schedule();
        });

        this.onCleanup(() => this.#cancel());
    }

    /* ---------------------------------------------------- */

    #cancel() {
        cancelAnimationFrame(this.#raf);
        clearTimeout(this.#timer);
        this.#raf = 0;
        this.#timer = 0;
    }

    /** Фокус ставим после рендера вкладки, поэтому на следующем кадре (и с повторами, если поля ещё нет). */
    #schedule(tabName) {
        if ((performance.now() - this.#enabledAt) < GRACE_MS) return;

        this.#cancel();
        this.#raf = requestAnimationFrame(() => this.#focus(tabName, 1));
    }

    #activeTab() {
        const sidebar = ui.sidebar;
        return sidebar?.activeTab ?? sidebar?.tabGroups?.primary ?? null;
    }

    #focus(tabName, attempt) {
        if (!this.active) return;

        const sidebar = ui.sidebar;
        // Свёрнутый сайдбар: фокус в скрытом поле только раздражает.
        if (sidebar?.expanded === false) return;

        const name = this.#activeTab() ?? tabName;
        if (!name || this.config.excludeTabs?.has(name)) return;

        const root = ui[name]?.element
            ?? sidebar?.element?.querySelector(`.tab[data-tab="${name}"]`);
        const input = root?.querySelector(SEARCH_SELECTOR);

        if (!input) {
            // Нет поля: либо у вкладки поиска нет вовсе, либо оно ещё не отрисовано.
            if (root && (attempt < MAX_ATTEMPTS)) {
                this.#timer = setTimeout(() => this.#focus(tabName, attempt + 1), RETRY_DELAY);
            }
            return;
        }

        if (!input.offsetParent) return;

        // Пользователь уже печатает в другом поле — не отбираем фокус.
        const current = document.activeElement;
        if ((current !== input) && (current instanceof Element) && current.matches(EDITABLE)) return;

        input.focus({ preventScroll: true });
        if (this.config.selectText) input.select();
        log.debug(`sidebarAutofocus: focused search in "${name}"`);
    }
}
