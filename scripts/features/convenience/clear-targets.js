import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const RIGHT_BUTTON = 2;

/**
 * Сброс целей двойным правым кликом в пустоту.
 *
 * Два быстрых правых клика подряд по холсту, не задевая токены, снимают все
 * цели текущего пользователя. Правая кнопка с движением мыши — это панорамирование
 * холста, такой жест двойным кликом не считается. Клики с модификаторами (Ctrl, Shift,
 * Alt, Meta) и клики по токенам не учитываются.
 *
 * Слушатели висят на document в фазе перехвата и ничего не отменяют (preventDefault /
 * stopPropagation не вызываются), поэтому остальное поведение холста не меняется.
 */
export class ClearTargets extends Feature {
    static id = "clearTargets";
    static section = "canvas";
    static icon = "fa-solid fa-crosshairs";
    static kind = "convenience";

    static defineSettings() {
        const { NumberField } = foundry.data.fields;

        const number = (initial, min, max, step) => ({
            type: new NumberField({
                required: true, nullable: false, integer: true, min, max, step, initial
            }),
            default: initial
        });

        return {
            interval: number(400, 150, 1000, 50),
            tolerance: number(6, 1, 40, 1)
        };
    }

    /** Текущее нажатие правой кнопки на холсте: { x, y, moved }. */
    #press = null;
    /** Предыдущий «чистый» правый клик: { x, y, time }. */
    #last = null;

    onEnable() {
        this.listen(document, "pointerdown", this.#onDown, true);
        this.listen(document, "pointermove", this.#onMove, true);
        this.listen(document, "pointerup", this.#onUp, true);
        this.listen(window, "blur", this.#reset);
        this.onCleanup(this.#reset);
    }

    #reset = () => {
        this.#press = null;
        this.#last = null;
    };

    #isBoard(target) {
        return (target instanceof HTMLCanvasElement) && (target.id === "board");
    }

    #onDown = event => {
        if (event.button !== RIGHT_BUTTON) {
            // Любое другое нажатие разрывает последовательность двух правых кликов.
            this.#reset();
            return;
        }

        const modified = event.ctrlKey || event.shiftKey || event.altKey || event.metaKey;
        if (modified || !this.#isBoard(event.target)) {
            this.#reset();
            return;
        }

        this.#press = { x: event.clientX, y: event.clientY, moved: false };
    };

    #onMove = event => {
        const press = this.#press;
        if (!press || press.moved) return;

        const { tolerance } = this.config;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > tolerance) {
            press.moved = true;
            this.#last = null;
        }
    };

    #onUp = event => {
        if (event.button !== RIGHT_BUTTON) return;

        const press = this.#press;
        this.#press = null;
        if (!press || press.moved) return;

        const { interval, tolerance } = this.config;
        const now = performance.now();
        const last = this.#last;

        if (this.#hitsToken(event.clientX, event.clientY)) {
            this.#last = null;
            return;
        }

        const isDouble = last
            && ((now - last.time) <= interval)
            && (Math.hypot(event.clientX - last.x, event.clientY - last.y) <= tolerance * 2);

        if (!isDouble) {
            this.#last = { x: event.clientX, y: event.clientY, time: now };
            return;
        }

        this.#last = null;
        this.#clear();
    };

    /** Есть ли под курсором видимый токен (тогда это не «пустота»). */
    #hitsToken(clientX, clientY) {
        const tokens = canvas?.tokens?.placeables;
        if (!tokens?.length) return false;

        // Сверить с исходниками v14: canvasCoordinatesFromClient (client/canvas/board.mjs).
        const point = canvas.canvasCoordinatesFromClient?.({ x: clientX, y: clientY })
            ?? canvas.stage.toLocal(new PIXI.Point(clientX, clientY));

        return tokens.some(token => token.visible && token.bounds.contains(point.x, point.y));
    }

    #clear() {
        const user = game.user;
        if (!user?.targets?.size) return;

        const count = user.targets.size;
        // Сверить с исходниками v14: User#updateTokenTargets (client/documents/user.mjs).
        if (typeof user.updateTokenTargets === "function") {
            user.updateTokenTargets([]);
        } else {
            for (const token of Array.from(user.targets)) {
                token.setTarget(false, { releaseOthers: false, groupSelection: true });
            }
        }
        user.broadcastActivity?.({ targets: [] });

        log.debug(`clearTargets: cleared ${count} target(s)`);
    }
}
