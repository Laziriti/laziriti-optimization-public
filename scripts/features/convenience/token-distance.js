import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.tokenDistance";

const MODES = ["edges", "centers"];
const PLACEMENTS = ["top", "bottom"];

/**
 * Расстояние до токенов.
 *
 * Источник — выбранный токен (если выбрано несколько, берётся первый). Подпись с расстоянием
 * рисуется прямо над целевым токеном. Режимы (независимые):
 *   showOnHover    — при обычном наведении на токен;
 *   showOnHoverAlt — при наведении, только пока зажат Alt;
 *   showAllOnAlt   — пока зажат Alt, у всех видимых вам токенов.
 *
 * Расстояние считается сеткой сцены (`canvas.grid.measurePath`), поэтому правила диагоналей
 * берутся из настроек сцены. С опцией «учитывать высоту» итог — гипотенуза из расстояния
 * по карте и разницы elevation.
 *
 * Режим "edges" — между ближайшими клетками токенов (соседние токены = 1 клетка, как в D&D);
 * "centers" — между центрами. Для больших токенов ближайшие точки ищутся приближённо
 * (зажим центра соседа в рамку токена), на гексагональных сетках результат тоже приблизительный.
 *
 * Подпись стоит над токеном (или под ним) и обходит то, что уже там нарисовано: подпись высоты
 * (elevation), оценку здоровья модуля Health Estimate (если она сверху) и плашку имени.
 *
 * Подписи лежат в собственном контейнере в `canvas.interface` (выше слоя токенов), а не в токене:
 * ядро меняет порядок токенов при наведении, перерисовывает их и стирает область под соседними
 * токенами (voidMesh). Положение берётся у токена каждый кадр, поэтому подпись едет вместе с
 * анимацией. Пересчёт — в тикере холста после всех обновлений ядра, перед рендером.
 */
export class TokenDistance extends Feature {
    static id = "tokenDistance";
    static section = "canvas";
    static icon = "fa-solid fa-ruler-horizontal";
    static kind = "convenience";

    static defineSettings() {
        const { BooleanField, NumberField, StringField } = foundry.data.fields;

        const bool = (initial, group) => ({ type: new BooleanField({ initial }), default: initial, group });
        const choices = Object.fromEntries(MODES.map(id => [id, `${I18N}.Modes.${id}`]));
        const placements = Object.fromEntries(PLACEMENTS.map(id => [id, `${I18N}.Placements.${id}`]));

        return {
            showOnHover: bool(true, "show"),
            showOnHoverAlt: bool(false, "show"),
            showAllOnAlt: bool(true, "show"),
            mode: {
                type: new StringField({ required: true, blank: false, choices, initial: "edges" }),
                default: "edges",
                group: "measure"
            },
            useElevation: bool(true, "measure"),
            placement: {
                type: new StringField({ required: true, blank: false, choices: placements, initial: "top" }),
                default: "top",
                group: "look"
            },
            offset: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 0, max: 60, step: 1, initial: 8
                }),
                default: 8,
                group: "look"
            }
        };
    }

    /** @type {Map<string, PIXI.Text>} подписи по id токена (пул: не создаём заново на каждый кадр). */
    #labels = new Map();
    /** Собственный контейнер подписей в canvas.interface, над слоем токенов. */
    #overlay = null;
    #ticker = null;
    #alt = false;
    #lastError = "";

    onEnable() {
        // Пересчёт идёт каждый кадр в тикере PIXI с приоритетом ниже всех обновлений ядра
        // (флаги отрисовки, анимации, восприятие) и выше рендера: подпись всегда рисуется
        // по уже актуальному состоянию и ничего не успевает её перекрыть или сбросить.
        this.#attach();
        this.hook("canvasReady", () => this.#attach());
        this.hook("canvasTearDown", () => this.#dropOverlay());

        // Состояние Alt берём из самого события, а не из «нажата/отпущена клавиша Alt»: так оно
        // не залипает, если Alt отпустили вне окна, и работает с правым Alt (AltGraph).
        const capture = { capture: true, passive: true };
        this.listen(window, "keydown", this.#syncAlt, capture);
        this.listen(window, "keyup", this.#syncAlt, capture);
        this.listen(window, "pointermove", this.#syncAlt, capture);
        this.listen(window, "blur", this.#onBlur);

        this.onCleanup(() => {
            this.#detach();
            this.#dropOverlay();
            this.#alt = false;
        });
    }

    /* ---------------------------------------------------- */

    /** Подписаться на тикер холста (повторно — если приложение холста пересоздали). */
    #attach() {
        const ticker = canvas?.app?.ticker;
        if (!ticker || (ticker === this.#ticker)) return;

        this.#detach();
        ticker.add(this.#tick, undefined, PIXI.UPDATE_PRIORITY.LOW + 10);
        this.#ticker = ticker;
    }

    #detach() {
        this.#ticker?.remove(this.#tick);
        this.#ticker = null;
    }

    #syncAlt = event => {
        // Ядро само шлёт синтетические pointermove (MouseInteractionManager.emulateMoveEvent)
        // с altKey от последнего настоящего движения мыши — он устаревший и сбрасывает/включает Alt зря.
        if (!event.isTrusted) return;
        this.#alt = Boolean(event.altKey);
    };

    #onBlur = () => {
        this.#alt = false;
    };

    #tick = () => {
        if (!this.active) return;

        try {
            this.#refresh();
        } catch (error) {
            this.#logOnce("refresh failed", error);
        }
    };

    /** Логировать одинаковую ошибку один раз, чтобы цикл по кадрам не засорял консоль. */
    #logOnce(message, error) {
        const key = `${message}: ${error?.message}`;
        if (key === this.#lastError) return;
        this.#lastError = key;
        log.error(`tokenDistance: ${message}`, error);
    }

    /** Контейнер подписей: создаётся заново, если холст пересоздан. */
    #getOverlay() {
        const parent = canvas.interface;
        if (!parent) return null;

        if (this.#overlay && (this.#overlay.destroyed || (this.#overlay.parent !== parent))) this.#dropOverlay();

        if (!this.#overlay) {
            const overlay = new PIXI.Container();
            overlay.eventMode = "none";
            overlay.interactiveChildren = false;
            // Выше слоя токенов и рисунков, но под всплывающим текстом интерфейса.
            overlay.zIndex = (CONFIG.Canvas.groups?.interface?.zIndexScrollingText ?? 1100) - 1;
            parent.addChild(overlay);
            this.#overlay = overlay;
        }

        return this.#overlay;
    }

    #dropOverlay() {
        this.#labels.clear();
        if (this.#overlay && !this.#overlay.destroyed) this.#overlay.destroy({ children: true });
        this.#overlay = null;
    }

    /* ---------------------------------------------------- */

    #source() {
        return canvas?.tokens?.controlled?.[0] ?? null;
    }

    /**
     * Токен под курсором по данным ядра, кроме `exclude`. Поле слоя `hover` ненадёжно: `_onHoverOut`
     * обнуляет его безусловно (даже если наведение уже перешло на другой токен), поэтому при
     * неудаче смотрим флаг `hover` у самих токенов.
     */
    #hovered(exclude = null) {
        const valid = token => token && token.hover && !token.destroyed && (token !== exclude);

        const layerHover = canvas?.tokens?.hover;
        if (valid(layerHover)) return layerHover;
        return canvas?.tokens?.placeables.find(valid) ?? null;
    }

    /** Токены, над которыми сейчас нужно показывать расстояние. */
    #targets(source) {
        const { showOnHover, showOnHoverAlt, showAllOnAlt } = this.config;

        if (this.#alt && showAllOnAlt) {
            return canvas.tokens.placeables.filter(token => (token !== source) && token.visible);
        }

        if (showOnHover || (this.#alt && showOnHoverAlt)) {
            const hovered = this.#hovered(source);
            if (hovered) return [hovered];
        }

        return [];
    }

    #refresh() {
        if (!canvas?.ready || !canvas.tokens) {
            this.#hideAll();
            return;
        }

        const source = this.#source();
        const targets = source ? this.#targets(source) : [];
        const shown = new Set();

        if (targets.length) {
            const units = canvas.scene?.grid?.units || canvas.grid.units || "";
            const fontSize = Math.max(12, Math.round(canvas.grid.size * 0.3));

            for (const token of targets) {
                // Сбой на одном токене не должен гасить подписи остальных.
                try {
                    const distance = this.#measure(source, token);
                    if (distance === null) continue;

                    const text = this.#label(token, fontSize);
                    if (!text) continue;

                    text.text = units ? `${this.#format(distance)} ${units}` : this.#format(distance);
                    this.#place(token, text);
                    text.visible = true;
                    shown.add(token.id);
                } catch (error) {
                    this.#logOnce("label failed", error);
                }
            }
        }

        for (const [id, text] of this.#labels) {
            if (text.destroyed || !canvas.tokens.get(id)) {
                if (!text.destroyed) text.destroy();
                this.#labels.delete(id);
            } else if (!shown.has(id)) text.visible = false;
        }
    }

    /** Поставить подпись над токеном или под ним, не наезжая на другие надписи токена. */
    #place(token, text) {
        const ui = canvas.dimensions?.uiScale ?? 1;
        const gap = this.config.offset * ui;
        const border = CONFIG.Canvas.objectBorderThickness * 0.75 * ui;
        const alive = object => object && !object.destroyed && object.visible;

        // Координаты внутри токена, потом переводим в холст по текущему положению токена
        // (оно меняется при анимации движения).
        let x = token.w / 2;
        let y;

        if (this.config.placement === "bottom") {
            y = token.h + border;
            const nameplate = token.nameplate;
            if (alive(nameplate) && nameplate.text) y = Math.max(y, nameplate.y + nameplate.height);
            y += gap;
            text.anchor.set(0.5, 0);
        } else {
            // Верхний край самой верхней надписи; подпись встаёт над ней.
            let top = -border;

            const tooltip = token.tooltip;
            if (alive(tooltip) && tooltip.text) top = Math.min(top, tooltip.y - tooltip.height);

            // Health Estimate рисует текст над токеном в canvas.interface (позиция «сверху») и сдвигает его на `height`.
            const estimate = token.healthEstimate;
            const healthEstimate = game.healthEstimate;
            if (alive(estimate) && (healthEstimate?.position === "a")) {
                top = Math.min(top, (Number(healthEstimate.height) || 0) - 2 - estimate.height);
            }

            y = (Number.isFinite(top) ? top : -border) - gap;
            text.anchor.set(0.5, 1);
        }

        text.position.set(token.position.x + x, token.position.y + y);
    }

    #hideAll() {
        for (const text of this.#labels.values()) {
            if (!text.destroyed) text.visible = false;
        }
    }

    #format(value) {
        return String(Math.round(value * 10) / 10);
    }

    /** Подпись токена: переиспользуем, пересоздаём, если контейнер или сама подпись уничтожены. */
    #label(token, fontSize) {
        const overlay = this.#getOverlay();
        if (!overlay) return null;

        let text = this.#labels.get(token.id);

        if (text && (text.destroyed || (text.parent !== overlay))) {
            if (!text.destroyed) text.destroy();
            text = null;
        }

        if (!text) {
            // Сверить с исходниками v14: foundry.canvas.containers.PreciseText и getTextStyle.
            const PreciseText = foundry.canvas?.containers?.PreciseText ?? globalThis.PreciseText;
            if (!PreciseText) return null;

            const style = PreciseText.getTextStyle({
                fontSize,
                fill: "#ffffff",
                stroke: "#000000",
                strokeThickness: Math.max(3, Math.round(fontSize / 5)),
                dropShadow: false
            });

            text = new PreciseText("", style);
            text.anchor.set(0.5, 1);
            text.eventMode = "none";
            overlay.addChild(text);
            this.#labels.set(token.id, text);
        } else if (text.style.fontSize !== fontSize) {
            text.style.fontSize = fontSize;
        }

        return text;
    }

    /* ---------------------------------------------------- */
    /*  Измерение                                           */
    /* ---------------------------------------------------- */

    /** @returns {number|null} расстояние в единицах сцены */
    #measure(source, target) {
        try {
            const grid = canvas.grid;

            let from;
            let to;
            if (this.config.mode === "centers") {
                from = source.center;
                to = target.center;
            } else {
                [from, to] = this.#nearestPoints(source, target);
            }

            let distance = grid.measurePath([from, to]).distance;

            if (this.config.useElevation) {
                const delta = Math.abs((target.document.elevation ?? 0) - (source.document.elevation ?? 0));
                if (delta) distance = Math.hypot(distance, delta);
            }

            return distance;
        } catch (error) {
            log.error("tokenDistance: measure failed", error);
            return null;
        }
    }

    /**
     * Ближайшие друг к другу точки (центры клеток на сетке) двух токенов.
     * Два прохода: центр соседа → зажим в рамку токена → зажим в рамку соседа.
     */
    #nearestPoints(a, b) {
        const grid = canvas.grid;
        const gridless = grid.isGridless;

        let pa = a.center;
        let pb = b.center;

        for (let i = 0; i < 2; i++) {
            pa = this.#clampToToken(a, pb, gridless);
            pb = this.#clampToToken(b, pa, gridless);
        }

        return [pa, pb];
    }

    /** Ближайшая к точке `p` точка внутри рамки токена (на сетке — центр клетки токена). */
    #clampToToken(token, p, gridless) {
        const rect = token.bounds;
        const grid = canvas.grid;
        // Отступ в полклетки: зажатая точка гарантированно попадает в клетку токена.
        const inset = gridless ? 0 : Math.min(grid.sizeX, grid.sizeY) / 2;

        const clamp = (value, min, max) => ((max - min) <= 2 * inset)
            ? (min + max) / 2
            : Math.min(Math.max(value, min + inset), max - inset);

        const point = {
            x: clamp(p.x, rect.left, rect.right),
            y: clamp(p.y, rect.top, rect.bottom)
        };

        return gridless ? point : grid.getCenterPoint(point);
    }
}
