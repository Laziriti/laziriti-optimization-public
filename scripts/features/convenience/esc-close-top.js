import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

/** Поля, где Esc принадлежит редактированию, а не закрытию окон. */
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * Esc закрывает одно окно.
 *
 * Ядро по Esc закрывает сразу все открытые окна. Здесь Esc закрывает только верхнее
 * (с наибольшим z-index, то есть то, с которым работали последним). Окна, которые
 * сами обрабатывают Esc (как окно архива сцен), получают клавишу раньше нас и не страдают.
 *
 * Мы слушаем document в фазе всплытия: это раньше обработчика ядра на window, но позже
 * элементов окна. Ядро видит Esc, только когда мы его не обработали:
 *   — окон не осталось (снять выделение, открыть главное меню — как обычно);
 *   — фокус в поле ввода или открыто контекстное меню;
 *   — нажат Esc с модификатором.
 */
export class EscCloseTop extends Feature {
    static id = "escCloseTop";
    static section = "windows";
    static icon = "fa-solid fa-rectangle-xmark";
    static kind = "convenience";

    static defineSettings() {
        return {
            excludedSelectors: {
                type: new foundry.data.fields.StringField({
                    required: true, nullable: false, blank: true, initial: "#tokenbar",
                    validate: value => {
                        if (!value.trim()) return true;
                        try {
                            document.querySelector(value);
                            return true;
                        } catch {
                            return false;
                        }
                    }
                }),
                default: "#tokenbar"
            }
        };
    }

    /** Esc уже обработан нами и ещё не отпущен: автоповтор не должен долететь до ядра. */
    #consumed = false;

    onEnable() {
        this.listen(document, "keydown", this.#onKeyDown);
        this.listen(document, "keyup", this.#onKeyUp);
        this.onCleanup(() => { this.#consumed = false; });
    }

    #onKeyDown = event => {
        if ((event.key !== "Escape") || event.defaultPrevented) return;
        if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;

        // Удержание клавиши: без этого повторы дошли бы до ядра, и оно закрыло бы остальные окна.
        if (event.repeat && this.#consumed) {
            event.stopPropagation();
            return;
        }

        if ((event.target instanceof Element) && event.target.closest(EDITABLE)) return;
        // Открытое контекстное меню Esc закрывает сам (ядро), окна не трогаем.
        // ui.context может ссылаться на уже закрытое меню, поэтому учитываем только элемент, который есть в документе.
        const menu = ui.context?.element;
        if ((menu instanceof Element) && menu.isConnected) return;
        if (document.getElementById("context-menu")) return;

        const top = this.#topWindow();
        if (!top) return;

        this.#consumed = true;
        event.preventDefault();
        event.stopPropagation();

        Promise.resolve(top.close()).catch(error => log.error("Esc close: failed to close window", error));
    };

    #onKeyUp = event => {
        if (event.key === "Escape") this.#consumed = false;
    };

    /** Верхнее по z-index развёрнутое окно в этом документе (всплывающие окна браузера не считаются). */
    #topWindow() {
        let top = null;
        let topZ = -Infinity;
        const excluded = (this.config.excludedSelectors ?? "#tokenbar").trim();

        for (const app of foundry.applications.instances.values()) {
            if (!app.rendered || !app.hasFrame || app.minimized) continue;

            const element = app.element;
            if (!element?.isConnected || (element.ownerDocument !== document)) continue;

            // Панель может быть самим окном или находиться внутри его рамки.
            if (excluded && (element.matches(excluded) || element.querySelector(excluded))) continue;

            // Порядок на экране определяет вычисленный z-index; position.zIndex — запасной вариант.
            const computed = Number.parseInt(getComputedStyle(element).zIndex, 10);
            const z = Number.isNaN(computed) ? (Number(app.position?.zIndex) || 0) : computed;

            if (z >= topZ) {
                top = app;
                topZ = z;
            }
        }

        return top;
    }
}
