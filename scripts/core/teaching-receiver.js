import { defineSocketHandler } from "./socket.js";
import { log } from "./logger.js";

/**
 * Приёмник подсветки для режима обучения.
 *
 * Работает у всех пользователей всегда, независимо от настроек: мастер сам решает,
 * когда начинать показ (см. features/convenience/teaching-mode.js). Пока сигналов нет, приёмник
 * ничего не делает: ни слушателей, ни таймеров, только зарегистрированный обработчик сокета.
 *
 * Подсвечивается ровно один элемент: класс `lazopt-teach-highlight` (стили — styles/module.css).
 * Подсветка снимается сама через `ttl` мс без обновлений, по сигналу «стоп» и при исчезновении элемента.
 */

/** Имена обработчиков сокета. */
export const TEACH_HIGHLIGHT = "lazopt.teach.highlight";
export const TEACH_CLEAR = "lazopt.teach.clear";

const CLASS = "lazopt-teach-highlight";
const CLICK_CLASS = "lazopt-teach-click";

const MIN_TTL = 300;
const MAX_TTL = 10000;
const MAX_SELECTOR = 1000;

/** @type {Element|null} */
let current = null;
let timer = 0;

function clear() {
    clearTimeout(timer);
    timer = 0;
    current?.classList.remove(CLASS, CLICK_CLASS);
    current = null;
}

/**
 * Сигнал пришёл от мастера? Сокет доступен любому клиенту, поэтому подсветку от игроков игнорируем.
 * Если socketlib не сообщил отправителя, сигнал не блокируем: подсветка только добавляет класс.
 * @param {object} context  this обработчика socketlib
 */
function fromGm(context) {
    const userId = context?.socketdata?.userId;
    if (!userId) return true;
    return Boolean(game.users.get(userId)?.isGM);
}

function show({ selector, click = false, ttl = 1500 } = {}) {
    if ((typeof selector !== "string") || !selector || (selector.length > MAX_SELECTOR)) return;

    let element = null;
    try {
        element = document.querySelector(selector);
    } catch {
        return;
    }

    // Элемента нет (у игрока не открыто такое окно): прошлую подсветку не оставляем.
    if (!element) {
        log.debug("teaching: element not found for selector", selector);
        return clear();
    }
    log.debug("teaching: highlight", selector);

    if (current && (current !== element)) current.classList.remove(CLASS, CLICK_CLASS);
    current = element;
    element.classList.add(CLASS);

    if (click) {
        // Перезапуск анимации «клика»: класс снимаем, пересчитываем раскладку, возвращаем.
        element.classList.remove(CLICK_CLASS);
        void element.offsetWidth;
        element.classList.add(CLICK_CLASS);
    }

    const hold = Math.min(Math.max(Number(ttl) || 0, MIN_TTL), MAX_TTL);
    clearTimeout(timer);
    timer = setTimeout(clear, hold);
}

defineSocketHandler(TEACH_HIGHLIGHT, function(payload) {
    log.debug("teaching: signal received", this?.socketdata?.userId, payload);
    if (!fromGm(this)) return log.debug("teaching: signal ignored, sender is not GM");
    show(payload);
});

defineSocketHandler(TEACH_CLEAR, function() {
    if (!fromGm(this)) return;
    clear();
});
