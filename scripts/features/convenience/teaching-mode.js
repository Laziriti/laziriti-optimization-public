import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { buildSelector } from "../../core/css-path.js";
import { getSocket } from "../../core/socket.js";
import { TEACH_CLEAR, TEACH_HIGHLIGHT } from "../../core/teaching-receiver.js";

/** Что подсвечиваем у игрока: ближайший «осмысленный» предок элемента под курсором мастера. */
const MEANINGFUL = "button, a, [data-action], [data-tab], [data-item-id], input, select, textarea, label, summary, li, .window-title";

/** Элементы, над которыми мастер водит мышью, но игрокам показывать это не нужно. */
const SKIP = ".lazopt-settings, .lazopt-teach-badge";

/**
 * Режим обучения (отправитель, только ГМ).
 *
 * Пока режим показа включён, мастер водит мышью по интерфейсу, а у выбранных игроков (или у всех
 * активных, если никто не выбран) подсвечивается и пульсирует тот же элемент. Элемент находится по
 * CSS-селектору (core/css-path.js), который строится у мастера и разрешается у игрока. Если у игрока
 * такого элемента нет (не открыто то же окно, другая тема), у него ничего не подсвечивается.
 *
 * Приёмник (core/teaching-receiver.js) работает у всех всегда и от настроек не зависит.
 * Эта фича только отправляет сигналы и только тогда, когда мастер включил показ:
 *   - клавиша «Режим обучения: включить/выключить» (назначается в настройках управления);
 *   - game.modules.get("laziriti-optimization").api.features.get("teachingMode").toggle().
 * Пока показ включён, в углу экрана мастера висит плашка. Показ останавливается при выключении фичи
 * и при любом изменении её настроек.
 *
 * Подсвечивается только DOM интерфейса; холст (токены, сцена) не передаётся.
 */
export class TeachingMode extends Feature {
    static id = "teachingMode";
    static section = "interface";
    static gmOnly = true;
    static icon = "fa-solid fa-chalkboard-user";
    static kind = "convenience";

    static defineSettings() {
        const { NumberField, SetField, StringField, BooleanField } = foundry.data.fields;

        const number = (initial, min, max, step, group) => ({
            type: new NumberField({
                required: true, nullable: false, integer: true, min, max, step, initial
            }),
            default: initial,
            group
        });

        // Выбор игроков строится лениво: к моменту регистрации настроек (init) пользователей ещё нет.
        // У recipients scope "user": id игроков свои в каждом мире, а клиентское хранилище общее для всех миров браузера.
        const players = () => Object.fromEntries(
            (game.users?.contents ?? [])
                .filter(user => !user.isGM)
                .map(user => [user.id, user.name])
        );

        return {
            recipients: {
                type: new SetField(new StringField({ choices: players })),
                default: [],
                scope: "user",
                group: "who"
            },
            clickPulse: {
                type: new BooleanField({ initial: true }),
                default: true,
                group: "look"
            },
            ttl: number(3, 1, 10, 1, "look"),
            throttle: number(80, 30, 500, 10, "look")
        };
    }

    #broadcasting = false;
    #badge = null;

    /** Последний элемент под курсором, который обработан, и последний отправленный селектор. */
    #lastTarget = null;
    #lastSelector = null;

    /** Тротлинг: последний элемент под курсором и таймер отложенной обработки. */
    #latest = null;
    #timer = 0;

    #warnedNoSocket = false;

    get broadcasting() {
        return this.#broadcasting;
    }

    onEnable() {
        this.listen(document, "pointermove", this.#onMove, { capture: true, passive: true });
        this.listen(document, "pointerdown", this.#onDown, { capture: true, passive: true });
        this.onCleanup(() => this.stop(true));
    }

    /* ---------------------------------------------------- */
    /*  Управление показом                                  */
    /* ---------------------------------------------------- */

    toggle() {
        return this.#broadcasting ? this.stop() : this.start();
    }

    start() {
        if (!this.active || this.#broadcasting) return this.#broadcasting;

        if (!getSocket()) {
            ui.notifications.warn(game.i18n.localize(`${this.constructor.i18nKey}.NoSocket`));
            return false;
        }

        this.#broadcasting = true;
        this.#lastTarget = null;
        this.#lastSelector = null;
        this.#showBadge();
        ui.notifications.info(game.i18n.localize(`${this.constructor.i18nKey}.Started`));
        return true;
    }

    stop(silent = false) {
        if (!this.#broadcasting) return false;

        this.#broadcasting = false;
        clearTimeout(this.#timer);
        this.#timer = 0;
        this.#latest = null;
        this.#lastTarget = null;
        this.#lastSelector = null;
        this.#hideBadge();
        this.#send(TEACH_CLEAR);

        // При выключении/перезапуске фичи (silent) уведомление не нужно.
        if (!silent) ui.notifications.info(game.i18n.localize(`${this.constructor.i18nKey}.Stopped`));
        return false;
    }

    /* ---------------------------------------------------- */
    /*  Отправка                                            */
    /* ---------------------------------------------------- */

    /** Активные игроки: выбранные в настройках или все, если выбор пуст. */
    #recipients() {
        const chosen = this.config.recipients;
        return game.users
            .filter(user => user.active && !user.isGM && (!chosen?.size || chosen.has(user.id)))
            .map(user => user.id);
    }

    #send(handler, payload) {
        const socket = getSocket();
        if (!socket) {
            if (!this.#warnedNoSocket) {
                this.#warnedNoSocket = true;
                log.warn("teachingMode: socketlib is not ready, nothing is sent");
            }
            return;
        }

        const ids = this.#recipients();
        if (!ids.length) {
            log.debug("teachingMode: no active recipients, nothing is sent");
            return;
        }

        log.debug("teachingMode: send", handler, ids, payload);
        const call = (payload === undefined)
            ? socket.executeForUsers(handler, ids)
            : socket.executeForUsers(handler, ids, payload);
        Promise.resolve(call).catch(error => log.warn("teachingMode: send failed", error));
    }

    /** Элемент для подсветки: ближайший осмысленный предок или сам элемент. */
    #resolve(target) {
        if (!(target instanceof Element) || !target.isConnected) return null;
        if (target.closest(SKIP)) return null;
        return target.closest(MEANINGFUL) ?? target;
    }

    #highlight(element, click = false) {
        const selector = element ? buildSelector(element) : null;
        if (element && !selector) log.debug("teachingMode: no selector for", element);

        if (!selector) {
            // Над холстом или элементом без селектора: один раз гасим подсветку у игроков.
            if (this.#lastSelector !== null) {
                this.#lastSelector = null;
                this.#send(TEACH_CLEAR);
            }
            return;
        }

        if (!click && (selector === this.#lastSelector)) return;
        this.#lastSelector = selector;

        this.#send(TEACH_HIGHLIGHT, {
            selector,
            click,
            ttl: this.config.ttl * 1000
        });
    }

    /* ---------------------------------------------------- */
    /*  События мыши                                        */
    /* ---------------------------------------------------- */

    #onMove = event => {
        if (!this.#broadcasting) return;

        this.#latest = event.target;
        if (this.#timer) return;

        this.#timer = setTimeout(() => {
            this.#timer = 0;
            this.#process(this.#latest);
        }, this.config.throttle);
    };

    #process(target) {
        if (!this.#broadcasting || (target === this.#lastTarget)) return;
        this.#lastTarget = target;
        this.#highlight(this.#resolve(target));
    }

    #onDown = event => {
        if (!this.#broadcasting || !this.config.clickPulse || (event.button !== 0)) return;

        this.#lastTarget = event.target;
        this.#highlight(this.#resolve(event.target), true);
    };

    /* ---------------------------------------------------- */
    /*  Плашка «идёт показ»                                 */
    /* ---------------------------------------------------- */

    #showBadge() {
        this.#hideBadge();

        const badge = document.createElement("div");
        badge.className = "lazopt-teach-badge";
        badge.innerHTML = `<i class="fa-solid fa-chalkboard-user" inert></i> `;
        badge.append(game.i18n.localize(`${this.constructor.i18nKey}.Badge`));
        document.body.append(badge);
        this.#badge = badge;
    }

    #hideBadge() {
        this.#badge?.remove();
        this.#badge = null;
    }
}
