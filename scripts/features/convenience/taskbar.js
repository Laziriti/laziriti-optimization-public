import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { mountJournalSlots } from "./taskbar-journals.js";
import { JOURNAL_GRID_LIMITS } from "./taskbar-journal-sets.js";

const I18N = "LAZOPT.Features.taskbar";

/** Класс скрытого окна: свёрнутое окно убирается с экрана и живёт только в панели. */
const HIDDEN = "lazopt-tb-hidden";

/** Класс на время сворачивания/разворачивания: переходы отключены, ожидание анимации ядра пропускается. */
const INSTANT = "lazopt-tb-instant";

/** Кнопка «свернуть» в заголовке окна. */
const MINIMIZE_BUTTON = "lazopt-tb-minimize";

/** Класс панели «поверх всего»: поднимает её над полноэкранными слоями других модулей. */
const TOPMOST = "lazopt-tb-topmost";

const BODY_CLASS = "lazopt-taskbar-on";
const HOTBAR_DOCKED = "lazopt-hotbar-docked";

/** Задержки наведения (мс): открыть список окон группы / закрыть после ухода курсора. */
const HOVER_OPEN_DELAY = 200;
const HOVER_CLOSE_DELAY = 300;

const DEFAULT_ICON = "fa-solid fa-window-maximize";

function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function icon(classes) {
    return make("i", `lazopt-tb-icon fa-fw ${classes || DEFAULT_ICON}`);
}

/**
 * Панель задач, как в Windows.
 *
 * Внизу экрана появляется полоса с кнопками окон. Окна одного вида (листы персонажей, предметов,
 * журналов…) склеиваются в одну кнопку со счётчиком: наведение или клик открывает список этих окон.
 * Двойной клик по заголовку (или кнопка из других модулей) убирает окно в панель вместо сворачивания
 * в заголовок на месте; клик по кнопке возвращает окно, а клик по кнопке активного окна сворачивает его.
 *
 * В заголовок окна добавляется кнопка «свернуть» (полоска) рядом с «закрыть».
 *
 * Хотбар можно встроить в правый край панели (уменьшенным): сам элемент #hotbar переезжает в панель,
 * при выключении фичи возвращается на место.
 *
 * Ядро не умеет прятать свёрнутое окно, поэтому сразу после minimize() мы добавляем окну класс HIDDEN
 * (content-visibility: hidden — браузер хранит раскладку, и возврат окна быстрый, в отличие от display: none);
 * maximize() этот класс снимает. Анимацию сворачивания ядра отключаем: переход max-width/max-height
 * на тяжёлом листе заставляет браузер пересчитывать раскладку каждый кадр (на глаз это «подтормаживание»).
 * Состояние «свёрнуто» остаётся у ядра, а панель каждый раз строится заново из
 * foundry.applications.instances (отдельного списка окон у нас нет).
 * Окна ApplicationV1 и окна в отдельных окнах браузера панель не показывает.
 */
export class Taskbar extends Feature {
    static id = "taskbar";
    static section = "windows";
    static icon = "fa-solid fa-window-restore";
    static kind = "convenience";

    static defineSettings() {
        const { BooleanField, NumberField, StringField } = foundry.data.fields;

        const choice = (prefix, ids, initial) => ({
            type: new StringField({
                required: true,
                blank: false,
                choices: Object.fromEntries(ids.map(id => [id, `${I18N}.${prefix}.${id}`])),
                initial
            }),
            default: initial
        });
        const bool = initial => ({ type: new BooleanField({ initial }), default: initial });
        const gridSize = (initial, max) => ({
            type: new NumberField({ required: true, nullable: false, integer: true, min: 1, max, initial }),
            default: initial
        });

        return {
            scope: choice("Scope", ["all", "minimized"], "all"),
            sceneRestore: choice("SceneRestore", ["previous", "all"], "previous"),
            group: bool(true),
            hoverOpen: bool(true),
            solid: bool(false),
            topmost: bool(false),
            hotbar: choice("Hotbar", ["normal", "docked"], "normal"),
            hotbarScale: {
                type: new NumberField({
                    required: true, nullable: false, integer: true, min: 40, max: 100, step: 5, initial: 70
                }),
                default: 70
            },
            journalPanel: bool(false),
            journalMode: choice("JournalMode", ["reader", "compact"], "reader"),
            journalWidth: choice("JournalWidth", ["full", "sidebar"], "full"),
            journalRows: gridSize(1, JOURNAL_GRID_LIMITS.rows),
            journalColumns: gridSize(2, JOURNAL_GRID_LIMITS.columns)
        };
    }

    #bar = null;
    #items = null;
    #popup = null;
    #journals = null;

    #sceneButton = null;
    /** null — обычный режим; массив — окна, свёрнутые кнопкой «Показать сцену». */
    #sceneWindows = null;
    #sceneBusy = false;

    /** Кнопки групп в порядке отрисовки: ключ группы → элемент. */
    #buttons = new Map();
    /** Группы последней сборки: ключ → { key, label, icon, entries[] }. */
    #groups = new Map();
    /** Порядок групп по первому появлению: кнопки не прыгают, когда окна открываются и закрываются. */
    #order = [];

    #popupKey = null;
    #popupPinned = false;

    #signature = "";
    #frame = 0;
    #clampFrame = 0;
    #openTimer = 0;
    #closeTimer = 0;

    /** Сворачивания в процессе: ядро ждёт окончания анимации, и maximize() должен дождаться её же. */
    #pending = new Map();

    /** Хотбар уже встроен в панель, и откат для него зарегистрирован. */
    #hotbarRestore = false;

    toggleJournalPanel() {
        if (!this.#journals) return false;
        this.#journals.toggle({ focus: true });
        return true;
    }

    /** Переключить «поверх всего» до следующего перезапуска фичи (начальное состояние задаёт настройка). */
    toggleTopmost() {
        if (!this.active || !this.#bar) return false;
        this.#bar.classList.toggle(TOPMOST);
        return true;
    }

    onEnable() {
        const feature = this;
        const proto = foundry.applications.api.ApplicationV2.prototype;

        document.body.classList.add(BODY_CLASS);

        this.#bar = make("div", "lazopt-taskbar");
        this.#bar.classList.toggle(TOPMOST, this.config.topmost);
        this.#bar.setAttribute("role", "toolbar");
        this.#items = make("div", "lazopt-tb-items");
        this.#sceneButton = make("button", "lazopt-tb-btn lazopt-tb-scene");
        this.#sceneButton.type = "button";
        this.#sceneButton.dataset.action = "showScene";
        this.#sceneButton.dataset.tooltipDirection = "UP";
        this.#sceneButton.append(icon("fa-solid fa-desktop"));
        this.#bar.append(this.#sceneButton, this.#items);
        document.body.append(this.#bar);

        this.onCleanup(() => {
            cancelAnimationFrame(this.#frame);
            clearTimeout(this.#openTimer);
            clearTimeout(this.#closeTimer);
            this.#frame = this.#openTimer = this.#closeTimer = 0;

            this.#bar?.remove();
            this.#bar = this.#items = this.#popup = null;
            this.#journals = null;
            this.#sceneButton = null;
            this.#sceneWindows = null;
            this.#sceneBusy = false;
            this.#buttons.clear();
            this.#groups.clear();
            this.#pending.clear();
            this.#order = [];
            this.#popupKey = null;
            this.#popupPinned = false;
            this.#signature = "";

            // Окна остаются свёрнутыми по-ядерному (полоса заголовка на месте): вернуть их на экран.
            for (const element of document.querySelectorAll(`.${HIDDEN}, .${INSTANT}`)) {
                element.classList.remove(HIDDEN, INSTANT);
            }
            for (const button of document.querySelectorAll(`.${MINIMIZE_BUTTON}`)) button.remove();
            document.body.classList.remove(BODY_CLASS);
        });

        if (this.config.journalPanel) {
            this.#journals = mountJournalSlots(this, this.#bar, this.#items, () => this.#closePopup());
        }

        this.listen(this.#bar, "click", this.#onClick);
        this.listen(this.#bar, "keydown", this.#onBarKeyDown);
        this.listen(this.#bar, "pointerover", this.#onPointerOver);
        this.listen(this.#bar, "pointerout", this.#onPointerOut);
        this.listen(document, "pointerdown", this.#onDocumentPointerDown, true);
        this.listen(document, "keydown", this.#onDocumentKeyDown, true);

        // Ядро ждёт transitionend до секунды; на элементах с INSTANT переходов нет, ждать нечего.
        this.patch(proto, "_awaitTransition", original => function (element, ...rest) {
            if (element?.classList?.contains(INSTANT)) return Promise.resolve();
            return original.call(this, element, ...rest);
        });

        this.patch(proto, "minimize", original => function (...args) {
            const was = this.minimized;
            const element = this.element;
            if (!was) element?.classList.add(INSTANT);

            // Размеры окна ядро снимает синхронно, до первого await: прятать можно сразу после вызова.
            const promise = original.apply(this, args);
            if (was || !this.minimized) {
                element?.classList.remove(INSTANT);
                return promise;
            }
            return feature.#afterMinimize(this, element, promise);
        });

        this.patch(proto, "maximize", original => async function (...args) {
            const pending = feature.#pending.get(this.id);
            if (pending) await pending.catch(() => {});

            const element = this.element;
            const wasMinimized = this.minimized;
            if (wasMinimized) element?.classList.add(INSTANT);
            element?.classList.remove(HIDDEN);

            try {
                const promise = original.apply(this, args);
                feature.#schedule();
                return await promise;
            } finally {
                if (wasMinimized) element?.classList.remove(INSTANT);
            }
        });

        // Единственное место, где ядро ограничивает положение окна: через него идут перетаскивание, ресайз и восстановление.
        if (this.config.solid) {
            this.patch(proto, "_updatePosition", original => function (position) {
                return feature.#keepAboveBar(this, original.call(this, position));
            });
            this.listen(window, "resize", () => this.#scheduleClamp());
            this.onCleanup(() => cancelAnimationFrame(this.#clampFrame));
        }

        this.patch(proto, "bringToFront", original => function (...args) {
            const result = original.apply(this, args);
            feature.#schedule();
            return result;
        });

        this.hook("renderApplicationV2", app => {
            this.#addMinimizeButton(app);
            this.#schedule();
        });
        this.hook("closeApplicationV2", app => {
            this.#pending.delete(app.id);
            this.#schedule();
        });

        if (this.config.hotbar === "docked") {
            this.#dockHotbar();
            // Хотбар мог ещё не отрисоваться; при перерисовке ядро оставляет его элемент на месте.
            this.hook("renderHotbar", () => this.#dockHotbar());
        }

        for (const app of foundry.applications.instances.values()) {
            if (!this.#canTrack(app)) continue;
            this.#addMinimizeButton(app);
            // Окна, свёрнутые до включения фичи, тоже уходят в панель.
            if (app.minimized) app.element.classList.add(HIDDEN);
        }

        this.#render();
        this.#scheduleClamp();
    }

    /* ---------------------------------------------------- */
    /*  «Пол»: окна не заходят под панель                   */
    /* ---------------------------------------------------- */

    /** Поправить результат _updatePosition так, чтобы нижний край окна не опускался ниже верхней границы панели. */
    #keepAboveBar(app, position) {
        const element = app.element;
        if (!this.#bar || !element || app.minimized || (element.ownerDocument !== document)) return position;

        const floor = this.#bar.getBoundingClientRect().top;
        if (!(floor > 0)) return position;

        const scale = position.scale ?? 1;
        // Ядро при height: "auto" уже выставило размер по содержимому, и рамка элемента равна фактической высоте.
        const scaledHeight = (position.height === "auto")
            ? element.getBoundingClientRect().height
            : position.height * scale;
        if ((position.top + scaledHeight) <= floor) return position;

        const top = floor - scaledHeight;
        if (top >= 0) return { ...position, top };

        // Окно выше свободной области: прижимаем к верху и, если можно, укорачиваем.
        if (position.height === "auto") return { ...position, top: 0 };
        const minHeight = Number.parseInt(getComputedStyle(element).minHeight, 10) || 0;
        return { ...position, top: 0, height: Math.max(minHeight, floor / scale) };
    }

    /** Окна, уже стоящие под панелью (панель включили, окно экрана уменьшили, хотбар подрос), поднять выше. */
    #scheduleClamp() {
        if (!this.config.solid) return;
        cancelAnimationFrame(this.#clampFrame);
        this.#clampFrame = requestAnimationFrame(() => {
            if (!this.active || !this.#bar) return;
            const floor = this.#bar.getBoundingClientRect().top;

            for (const app of foundry.applications.instances.values()) {
                if (!this.#canTrack(app) || app.minimized || !app.options.window.positioned) continue;
                if (app.element.getBoundingClientRect().bottom > (floor + 0.5)) app.setPosition({});
            }
        });
    }

    /* ---------------------------------------------------- */
    /*  Окна                                                */
    /* ---------------------------------------------------- */

    /** Окно может быть в панели: с рамкой, сворачиваемое, в этом же окне браузера. */
    #canTrack(app) {
        if (!app.rendered || !app.hasFrame || !app.options.window?.minimizable) return false;
        const element = app.element;
        return Boolean(element?.isConnected) && (element.ownerDocument === document);
    }

    /** Окно показывается в панели с текущей настройкой «Что показывать». */
    #isTracked(app) {
        return this.#canTrack(app) && ((this.config.scope === "all") || app.minimized);
    }

    async #afterMinimize(app, element, promise) {
        element?.classList.add(HIDDEN);
        this.#pending.set(app.id, promise);
        this.#schedule();

        try {
            await promise;
        } finally {
            if (this.#pending.get(app.id) === promise) this.#pending.delete(app.id);
            element?.classList.remove(INSTANT);
        }

        this.#schedule();
    }

    /** Кнопка «свернуть» (полоска) в заголовке окна: между «⋮» и «×». */
    #addMinimizeButton(app) {
        if (!this.#canTrack(app)) return;

        const header = app.element.querySelector(":scope > .window-header");
        const close = header?.querySelector('button[data-action="close"]');
        if (!close || header.querySelector(`.${MINIMIZE_BUTTON}`)) return;

        const label = game.i18n.localize(`${I18N}.Minimize`);
        const button = make("button", `header-control icon fa-solid fa-minus ${MINIMIZE_BUTTON}`);
        button.type = "button";
        button.dataset.tooltip = label;
        button.setAttribute("aria-label", label);
        button.addEventListener("click", event => {
            event.stopPropagation();
            event.preventDefault();
            if (event.button === 0) app.minimize();
        });
        close.before(button);
    }

    #title(app) {
        try {
            return String(app.title ?? "") || app.id;
        } catch {
            return app.id;
        }
    }

    #groupKey(app) {
        if (!this.config.group) return app.id;
        const doc = app.document;
        const base = app.constructor.name || app.id;
        return doc?.documentName ? `${base}:${doc.documentName}:${doc.type ?? ""}` : base;
    }

    /** Название группы из нескольких окон: «Персонаж», «Предмет», «Запись журнала»; без документа — заголовок первого окна. */
    #groupLabel(app, count) {
        if (count === 1) return this.#title(app);

        const doc = app.document;
        if (!doc?.documentName) return this.#title(app);

        const typeLabel = CONFIG[doc.documentName]?.typeLabels?.[doc.type];
        if (typeLabel) return game.i18n.localize(typeLabel);
        return game.i18n.localize(doc.constructor?.metadata?.label ?? doc.documentName);
    }

    #collectGroups() {
        const entries = [];

        for (const app of foundry.applications.instances.values()) {
            if (!this.#isTracked(app)) continue;
            entries.push({
                app,
                id: app.id,
                title: this.#title(app),
                icon: app.options.window?.icon || "",
                minimized: app.minimized,
                z: Number.parseInt(app.element.style.zIndex, 10) || Number(app.position?.zIndex) || 0,
                front: false
            });
        }

        // Активное окно — развёрнутое с наибольшим z-index (то, с которым работали последним).
        let front = null;
        for (const entry of entries) {
            if (!entry.minimized && (!front || (entry.z >= front.z))) front = entry;
        }
        if (front) front.front = true;

        const byKey = new Map();
        for (const entry of entries) {
            const key = this.#groupKey(entry.app);
            let group = byKey.get(key);
            if (!group) byKey.set(key, group = { key, entries: [] });
            group.entries.push(entry);
        }

        this.#order = this.#order.filter(key => byKey.has(key));
        for (const key of byKey.keys()) {
            if (!this.#order.includes(key)) this.#order.push(key);
        }

        const groups = new Map();
        for (const key of this.#order) {
            const group = byKey.get(key);
            const first = group.entries[0];
            group.label = this.#groupLabel(first.app, group.entries.length);
            group.icon = first.icon;
            groups.set(key, group);
        }
        return groups;
    }

    #isFront(app) {
        for (const group of this.#collectGroups().values()) {
            for (const entry of group.entries) {
                if (entry.app === app) return entry.front;
            }
        }
        return false;
    }

    /**
     * Вернуть окно из панели или вывести вперёд.
     * @param {boolean} toggle  Если окно уже активно — свернуть его (клик по кнопке одиночного окна).
     */
    async #activate(app, toggle) {
        try {
            if (app.minimized) {
                app.bringToFront();
                await app.maximize();
            } else if (toggle && this.#isFront(app)) {
                await app.minimize();
            } else {
                app.bringToFront();
            }
        } catch (error) {
            log.error("taskbar: failed to activate window", error);
        } finally {
            this.#schedule();
        }
    }

    /** Сворачивать и восстанавливать только внутренние сворачиваемые V2-окна. */
    async #toggleScene() {
        if (this.#sceneBusy) return;
        const button = this.#sceneButton;
        const apps = [...foundry.applications.instances.values()]
            .filter(app => this.#canTrack(app))
            .sort((a, b) => (Number(a.element.style.zIndex) || 0) - (Number(b.element.style.zIndex) || 0));
        const restore = this.#sceneWindows !== null || !apps.some(app => !app.minimized);
        const targets = restore
            ? (this.config.sceneRestore === "all" ? apps : (this.#sceneWindows ?? []))
            : apps.filter(app => !app.minimized);

        this.#closePopup();
        this.#sceneBusy = true;
        if (!restore) this.#sceneWindows = [];
        this.#updateSceneButton();

        try {
            for (const app of targets) {
                // Выключение или перезапуск фичи отменяет оставшиеся шаги.
                if (this.#sceneButton !== button) return;
                if (foundry.applications.instances.get(app.id) !== app || !this.#canTrack(app)) continue;
                try {
                    if (restore) {
                        if (!app.minimized) continue;
                        await app.maximize();
                        if (this.#sceneButton !== button) return;
                        if (this.#canTrack(app)) app.bringToFront();
                    } else {
                        if (app.minimized) continue;
                        await app.minimize();
                        if (this.#sceneButton !== button) return;
                        if (app.minimized) this.#sceneWindows.push(app);
                    }
                } catch (error) {
                    log.error("taskbar: failed to toggle scene window", error);
                }
            }
        } finally {
            if (this.#sceneButton === button) {
                if (restore || !this.#sceneWindows?.length) this.#sceneWindows = null;
                this.#sceneBusy = false;
                this.#updateSceneButton();
                this.#schedule();
            }
        }
    }

    #updateSceneButton() {
        if (!this.#sceneButton) return;
        const apps = [...foundry.applications.instances.values()].filter(app => this.#canTrack(app));
        const restore = this.#sceneWindows !== null
            || (this.config.sceneRestore === "all" && apps.length > 0 && apps.every(app => app.minimized));
        const label = game.i18n.localize(`${I18N}.${restore ? "RestoreWindows" : "ShowScene"}`);
        this.#sceneButton.dataset.tooltipText = label;
        this.#sceneButton.setAttribute("aria-label", label);
        this.#sceneButton.setAttribute("aria-pressed", String(this.#sceneWindows !== null));
        this.#sceneButton.classList.toggle("active", this.#sceneWindows !== null);
        this.#sceneButton.disabled = this.#sceneBusy || (!restore && !apps.some(app => !app.minimized));
    }

    /* ---------------------------------------------------- */
    /*  Отрисовка                                           */
    /* ---------------------------------------------------- */

    #schedule() {
        if (!this.active || this.#frame) return;
        this.#frame = requestAnimationFrame(() => {
            this.#frame = 0;
            this.#render();
        });
    }

    #render() {
        if (!this.active || !this.#items) return;
        this.#updateSceneButton();

        const groups = this.#collectGroups();
        this.#groups = groups;

        if (this.#popupKey && ((groups.get(this.#popupKey)?.entries.length ?? 0) < 2)) {
            this.#popupKey = null;
            this.#popupPinned = false;
        }

        // Перестраиваем DOM, только если что-то изменилось: иначе подсказки и наведение мигали бы на каждом клике по окнам.
        const signature = JSON.stringify([
            [...groups.values()].map(group => [
                group.key, group.label, group.icon,
                group.entries.map(entry => [entry.id, entry.title, entry.icon, entry.minimized, entry.front])
            ]),
            this.#popupKey
        ]);
        if (signature === this.#signature) return;
        this.#signature = signature;

        this.#buttons.clear();
        const buttons = [];
        for (const group of groups.values()) {
            const button = this.#buildButton(group);
            this.#buttons.set(group.key, button);
            buttons.push(button);
        }
        this.#items.replaceChildren(...buttons);

        this.#buildPopup();
    }

    #buildButton(group) {
        const count = group.entries.length;
        const button = make("button", "lazopt-tb-btn");
        button.type = "button";
        button.dataset.group = group.key;
        button.dataset.tooltipDirection = "UP";
        if (group.entries.some(entry => entry.front)) button.classList.add("active");
        if (group.entries.every(entry => entry.minimized)) button.classList.add("minimized");
        if (count > 1) button.classList.add("multi");

        button.append(icon(group.icon), make("span", "lazopt-tb-label", group.label));
        if (count > 1) button.append(make("span", "lazopt-tb-count", String(count)));
        else button.dataset.tooltipText = group.label;

        return button;
    }

    #buildPopup() {
        this.#popup?.remove();
        this.#popup = null;

        const group = this.#popupKey ? this.#groups.get(this.#popupKey) : null;
        const anchor = this.#popupKey ? this.#buttons.get(this.#popupKey) : null;
        if (!group || !anchor) return;

        const closeLabel = game.i18n.localize(`${I18N}.Close`);
        const popup = make("div", "lazopt-tb-popup");
        popup.setAttribute("role", "menu");

        for (const entry of group.entries) {
            const row = make("div", "lazopt-tb-row");
            row.dataset.app = entry.id;
            row.tabIndex = 0;
            row.setAttribute("role", "menuitem");
            if (entry.front) row.classList.add("active");
            if (entry.minimized) row.classList.add("minimized");

            const close = make("button", "lazopt-tb-close");
            close.type = "button";
            close.dataset.action = "close";
            close.setAttribute("aria-label", closeLabel);
            close.dataset.tooltipText = closeLabel;
            close.append(make("i", "fa-solid fa-xmark"));

            row.append(icon(entry.icon), make("span", "lazopt-tb-label", entry.title), close);
            popup.append(row);
        }

        this.#bar.append(popup);
        this.#popup = popup;

        // Список выравнивается по левому краю кнопки, но не вылезает за экран.
        const left = anchor.getBoundingClientRect().left;
        const max = document.documentElement.clientWidth - popup.offsetWidth - 4;
        popup.style.left = `${Math.max(4, Math.min(left, max))}px`;
    }

    /* ---------------------------------------------------- */
    /*  Список окон группы                                  */
    /* ---------------------------------------------------- */

    #openPopup(key, pinned) {
        clearTimeout(this.#openTimer);
        clearTimeout(this.#closeTimer);
        this.#popupKey = key;
        this.#popupPinned = pinned;
        this.#signature = "";
        this.#render();
    }

    #closePopup() {
        clearTimeout(this.#openTimer);
        clearTimeout(this.#closeTimer);
        if (!this.#popupKey) return;
        this.#popupKey = null;
        this.#popupPinned = false;
        this.#popup?.remove();
        this.#popup = null;
        this.#signature = "";
        this.#schedule();
    }

    #scheduleClose() {
        clearTimeout(this.#closeTimer);
        if (!this.#popupKey || this.#popupPinned) return;
        this.#closeTimer = setTimeout(() => this.#closePopup(), HOVER_CLOSE_DELAY);
    }

    /* ---------------------------------------------------- */
    /*  События панели                                      */
    /* ---------------------------------------------------- */

    #onClick = event => {
        const target = event.target;
        if (!(target instanceof Element)) return;

        if (target.closest('[data-action="showScene"]')) {
            void this.#toggleScene();
            return;
        }

        const row = target.closest(".lazopt-tb-row");
        if (row) {
            const app = foundry.applications.instances.get(row.dataset.app);
            if (target.closest("[data-action=close]")) {
                event.stopPropagation();
                app?.close();
                return;
            }
            this.#closePopup();
            if (app) this.#activate(app, false);
            return;
        }

        const button = target.closest(".lazopt-tb-btn");
        if (!button) return;

        const group = this.#groups.get(button.dataset.group);
        if (!group) return;

        if (group.entries.length === 1) {
            this.#closePopup();
            this.#activate(group.entries[0].app, true);
        } else if ((this.#popupKey === group.key) && this.#popupPinned) {
            this.#closePopup();
        } else {
            this.#openPopup(group.key, true);
        }
    };

    #onBarKeyDown = event => {
        if ((event.key !== "Enter") && (event.key !== " ")) return;
        const row = event.target instanceof Element ? event.target.closest(".lazopt-tb-row") : null;
        if (!row || (event.target !== row)) return;
        event.preventDefault();
        row.click();
    };

    #onPointerOver = event => {
        const target = event.target;
        if (!(target instanceof Element)) return;

        const zone = target.closest(".lazopt-tb-btn[data-group], .lazopt-tb-popup");
        if (!zone || zone.contains(event.relatedTarget)) return;

        // Курсор вернулся на кнопку или в список: отложенное закрытие отменяется.
        clearTimeout(this.#closeTimer);

        if (!this.config.hoverOpen || this.#journals?.isOpen || !zone.matches(".lazopt-tb-btn")) return;
        const key = zone.dataset.group;
        if ((this.#groups.get(key)?.entries.length ?? 0) < 2) return;
        if (this.#popupKey === key) return;

        clearTimeout(this.#openTimer);
        this.#openTimer = setTimeout(() => {
            if (this.active && !(this.#popupKey && this.#popupPinned)) this.#openPopup(key, false);
        }, HOVER_OPEN_DELAY);
    };

    #onPointerOut = event => {
        const target = event.target;
        if (!(target instanceof Element)) return;

        const zone = target.closest(".lazopt-tb-btn[data-group], .lazopt-tb-popup");
        if (!zone || zone.contains(event.relatedTarget)) return;

        clearTimeout(this.#openTimer);
        this.#scheduleClose();
    };

    /** Клик вне закреплённого списка закрывает его. */
    #onDocumentPointerDown = event => {
        const target = event.target;
        if (!(target instanceof Element)) return;

        if (this.#popupKey) {
            const inPopup = Boolean(target.closest(".lazopt-tb-popup"));
            const onOwnButton = target.closest(".lazopt-tb-btn")?.dataset.group === this.#popupKey;
            if (!inPopup && !onOwnButton) this.#closePopup();
        }
    };

    #onDocumentKeyDown = event => {
        if (event.key !== "Escape") return;
        const closedJournals = this.#journals?.dismiss();
        if (!closedJournals && !this.#popupKey) return;
        // Закрыли только раскрытую панель: окна по этому Esc закрываться не должны.
        event.stopPropagation();
        if (!closedJournals) this.#closePopup();
    };

    /* ---------------------------------------------------- */
    /*  Хотбар                                              */
    /* ---------------------------------------------------- */

    /** Переезд #hotbar в правый край панели; размер задаёт переменная --lazopt-hotbar-scale (см. taskbar.css). */
    #dockHotbar() {
        const hotbar = ui.hotbar?.element;
        if (!this.#bar || !hotbar?.isConnected || (hotbar.parentElement === this.#bar)) return;

        const parent = hotbar.parentNode;
        const next = hotbar.nextSibling;

        this.#bar.append(hotbar);
        document.body.classList.add(HOTBAR_DOCKED);
        document.body.style.setProperty("--lazopt-hotbar-scale", String(this.config.hotbarScale / 100));
        this.#scheduleClamp();

        if (this.#hotbarRestore) return;

        // Сработает раньше удаления панели (откат идёт в обратном порядке): хотбар не должен уйти вместе с ней.
        this.#hotbarRestore = true;
        this.onCleanup(() => {
            this.#hotbarRestore = false;
            document.body.classList.remove(HOTBAR_DOCKED);
            document.body.style.removeProperty("--lazopt-hotbar-scale");

            const current = ui.hotbar?.element;
            if (!current || (current.parentElement !== this.#bar)) return;

            const target = parent?.isConnected ? parent : document.getElementById("ui-bottom");
            target?.insertBefore(current, (next?.parentNode === target) ? next : null);
        });
    }
}
