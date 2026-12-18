/**
 * Построение CSS-селектора элемента интерфейса, по которому тот же элемент находится на другом клиенте.
 *
 * Селектор «лучшего усилия»: у разных пользователей разное число вкладок, сообщений, открытых окон,
 * поэтому позиции среди соседей (:nth-child) ненадёжны. Принципы:
 *   - якорь — ближайший предок со стабильным id (у окон AppV2 id строится по документу, а не по счётчику);
 *   - звенья соединяются пробелом (потомок), а не «>»: лишние обёртки у другого клиента не ломают селектор;
 *   - звено описывается своими признаками: теги, «смысловые» атрибуты (data-action, data-tab, …),
 *     подпись (aria-label/data-tooltip) и устойчивые классы; в селектор попадает как можно меньше звеньев —
 *     добавляются ближайшие предки с признаками, пока селектор не станет однозначным;
 *   - позиции (:nth-child) используются только если иначе элемент не отличить;
 *   - селектор проверяется на этом же клиенте: он обязан находить ровно один элемент — исходный.
 */

const MAX_DEPTH = 14;
const MAX_VALUE = 80;

/** Атрибуты, по которым элемент опознаётся одинаково у разных пользователей (по убыванию «силы»). */
const ATTRIBUTES = [
    "data-uuid", "data-item-id", "data-document-id", "data-entry-id", "data-message-id", "data-folder-id",
    "data-effect-id", "data-combatant-id", "data-pack", "data-slot", "data-tab", "data-action", "data-ability",
    "data-skill", "data-tool", "data-key", "name"
];

/** Подписи элементов (локализованный текст): слабее атрибутов, но отличают кнопки без data-атрибутов. */
const LABELS = ["aria-label", "data-tooltip", "title"];

/** Динамические id: счётчики окон AppV1 (app-12), подсказки, id с длинными числами. */
const DYNAMIC_ID = /^app-\d+$|^tooltip$|\d{6,}/;

/** Классы-состояния и классы модуля: у разных клиентов они отличаются, на них селектор не строим. */
const STATE_CLASSES = new Set([
    "active", "hover", "hovered", "focus", "focused", "expanded", "collapsed", "minimized", "minimizing",
    "maximizing", "hidden", "selected", "current", "open", "opened", "locked", "disabled", "checked", "pressed",
    "dragging", "faded", "highlight", "targeted", "controlled", "editable", "interactable", "scrollable"
]);

/** Элементы, на которые подсветку не отправляем: холст, подсказки и собственные элементы модуля. */
const IGNORED = "#board, .lazopt-teach-badge, #tooltip, .locked-tooltip";

const quote = value => `"${value.replace(/["\\]/g, "\\$&")}"`;

function childIndex(element) {
    return Array.prototype.indexOf.call(element.parentElement?.children ?? [], element) + 1;
}

function hasStableId(element) {
    return Boolean(element.id) && !DYNAMIC_ID.test(element.id);
}

function usable(value) {
    return Boolean(value) && (value.length <= MAX_VALUE) && !value.includes("<");
}

/** Части селектора из атрибутов: у сильного уровня берётся первый подходящий, у полного — все и подпись. */
function attributeParts(element, full) {
    const parts = [];

    for (const name of ATTRIBUTES) {
        const value = element.getAttribute(name);
        if (!usable(value)) continue;
        parts.push(`[${name}=${quote(value)}]`);
        if (!full) break;
    }

    if (full) {
        for (const name of LABELS) {
            const value = element.getAttribute(name);
            if (!usable(value)) continue;
            parts.push(`[${name}=${quote(value)}]`);
            break;
        }
    }

    return parts;
}

function classParts(element) {
    return [...element.classList]
        .filter(name => !STATE_CLASSES.has(name) && !/\d|^lazopt-/.test(name))
        .slice(0, 3)
        .map(name => `.${CSS.escape(name)}`);
}

/**
 * Описание звена цепочки.
 * @param {Element} element
 * @param {boolean} full  false — тег и главный атрибут; true — тег, все атрибуты, подпись и классы
 * @returns {{text: string, informative: boolean, anchor: boolean}}
 */
function describe(element, full) {
    const tag = element.localName;

    if (hasStableId(element)) {
        return { text: `${tag}#${CSS.escape(element.id)}`, informative: true, anchor: true };
    }

    const parts = attributeParts(element, full);
    if (full) parts.push(...classParts(element));

    return { text: tag + parts.join(""), informative: parts.length > 0, anchor: false };
}

function resolvesTo(selector, target) {
    try {
        const found = document.querySelectorAll(selector);
        return (found.length === 1) && (found[0] === target);
    } catch {
        return false;
    }
}

/** Цепочка от элемента вверх до ближайшего якоря (включительно) или до body. */
function ancestry(target) {
    const chain = [];
    let element = target;

    while (element && (element !== document.body) && (element !== document.documentElement)
        && (chain.length < MAX_DEPTH)) {
        chain.push(element);
        if (hasStableId(element)) break;
        element = element.parentElement;
    }

    return chain;
}

/**
 * Селектор из признаков без позиций. Сначала самые короткие варианты:
 * элемент + якорь, затем к ним по одному добавляются ближайшие предки с признаками.
 */
function bySignature(target, chain) {
    for (const full of [false, true]) {
        const nodes = chain.map(element => describe(element, full));
        const anchorIndex = nodes.findIndex(node => node.anchor);

        const picked = new Set([0]);
        if (anchorIndex > 0) picked.add(anchorIndex);

        // Индексы с бо́льшим номером — предки; в селекторе они идут первыми.
        const compose = () => [...picked].sort((a, b) => b - a).map(index => nodes[index].text).join(" ");

        let selector = compose();
        if (resolvesTo(selector, target)) return selector;

        for (let index = 1; index < nodes.length; index++) {
            if (picked.has(index) || !nodes[index].informative) continue;
            picked.add(index);
            selector = compose();
            if (resolvesTo(selector, target)) return selector;
        }
    }

    return null;
}

/** Запасной вариант: полный путь с позициями среди соседей (годится, только если интерфейс у клиентов одинаков). */
function byPosition(target) {
    const parts = [];
    let element = target;

    while (element && (element !== document.body) && (element !== document.documentElement)
        && (parts.length < MAX_DEPTH)) {
        if (hasStableId(element)) {
            parts.unshift(`${element.localName}#${CSS.escape(element.id)}`);
            break;
        }
        parts.unshift(`${element.localName}:nth-child(${childIndex(element)})`);
        element = element.parentElement;
    }

    if (!parts.length) return null;
    if (element === document.body) parts.unshift("body");

    const selector = parts.join(" > ");
    return resolvesTo(selector, target) ? selector : null;
}

/**
 * @param {Element} target
 * @returns {string|null} селектор или null, если для элемента подсветка не нужна/невозможна
 */
export function buildSelector(target) {
    if (!(target instanceof Element) || target.closest(IGNORED)) return null;

    return bySignature(target, ancestry(target)) ?? byPosition(target);
}
