import { round, median } from "./utils.js";

/**
 * Insert Probe — кто делает вставку любого элемента в страницу дорогой.
 *
 * Меряет «вставить пустой div → посчитать стили → посчитать раскладку»,
 * затем повторяет замер, по очереди скрывая (display: none) каждый
 * дочерний элемент body: открытые окна, интерфейс, канвас и т.д.
 * Если после скрытия какого-то элемента вставка дешевеет — виноват он.
 * Инлайновый display каждого элемента восстанавливается в finally.
 *
 *   game.modules.get("laziriti-optimization").api.profiler.insertTest()
 */

export function insertTest({ runs = 3 } = {}) {
    const result = {
        domNodes: countNodes(document.body),
        // Эталон: пересчёт стилей всего документа (наследуемая CSS-переменная на :root).
        fullStyleRecalc: measureFullRecalc(runs),
        baseline: measureInsert(runs),
        byElement: []
    };

    for (const element of [...document.body.children]) {
        if (!isCandidate(element)) continue;

        const ms = withHidden(element, () => measureInsert(runs));
        result.byElement.push({
            element: describe(element),
            nodes: countNodes(element),
            insertWithoutIt: ms.total,
            style: ms.style,
            layout: ms.layout,
            saved: round(result.baseline.total - ms.total)
        });
    }

    result.byElement.sort((a, b) => b.saved - a.saved);
    print(result);
    return result;
}

/**
 * Быстрая проверка «до/после»: сколько стоит вставка относительно полного пересчёта.
 * Доля не зависит от размера страницы, поэтому сравнима между разными наборами модулей.
 *
 *   game.modules.get("laziriti-optimization").api.profiler.check()
 */
export function quickCheck({ runs = 5 } = {}) {
    const full = measureFullRecalc(runs);
    const insert = measureInsert(runs);
    const share = full > 0 ? Math.round((insert.style / full) * 100) : 0;
    const bad = insert.style >= 10 && share >= 25;

    const result = {
        domNodes: countNodes(document.body),
        openWindows: [...foundry.applications.instances.values()].filter(app => app.rendered && app.hasFrame).length,
        fullStyleRecalc: full,
        insert: insert.total,
        insertStyle: insert.style,
        share,
        ok: !bad
    };

    console.log(
        `%cLazopt check%c ${bad ? "❌ ПРОБЛЕМА ЕСТЬ" : "✅ ОК"} — вставка ${insert.total} мс `
        + `(стили ${insert.style}) = ${share}% от полного пересчёта ${full} мс; `
        + `узлов ${result.domNodes}, окон ${result.openWindows}`,
        "color: #fff; background: #7a3cff; padding: 1px 4px; border-radius: 3px",
        "color: inherit"
    );
    return result;
}

/** Медианы: стили (getComputedStyle) и раскладка (offsetHeight) по отдельности. */
export function measureInsert(runs) {
    const style = [];
    const layout = [];
    for (let i = 0; i < runs; i++) {
        const element = document.createElement("div");
        element.style.cssText = "position: fixed; left: -9999px; top: 0; width: 10px; height: 10px;";

        void document.body.offsetHeight;
        const t0 = performance.now();
        document.body.append(element);
        void getComputedStyle(element).color;
        const t1 = performance.now();
        void element.offsetHeight;
        const t2 = performance.now();
        style.push(t1 - t0);
        layout.push(t2 - t1);

        element.remove();
        void document.body.offsetHeight;
    }
    const s = median(style);
    const l = median(layout);
    return { total: round(s + l), style: s, layout: l };
}

function measureFullRecalc(runs) {
    const root = document.documentElement;
    const times = [];
    for (let i = 0; i < runs; i++) {
        void document.body.offsetHeight;
        const t0 = performance.now();
        root.style.setProperty("--lazopt-probe", String(i + 1));
        void getComputedStyle(document.body).color;
        times.push(performance.now() - t0);
    }
    root.style.removeProperty("--lazopt-probe");
    void document.body.offsetHeight;
    return median(times);
}

function withHidden(element, fn) {
    const value = element.style.getPropertyValue("display");
    const priority = element.style.getPropertyPriority("display");
    try {
        element.style.setProperty("display", "none", "important");
        return fn();
    } finally {
        if (value) element.style.setProperty("display", value, priority);
        else element.style.removeProperty("display");
    }
}

function isCandidate(element) {
    if (["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(element.tagName)) return false;
    return getComputedStyle(element).display !== "none";
}

function describe(element) {
    const app = foundry.applications.instances.get(element.id);
    const name = app ? `${app.constructor.name} «${app.title ?? ""}»` : "";
    const id = element.id ? `#${element.id}` : "";
    const cls = element.classList.length ? `.${[...element.classList].slice(0, 3).join(".")}` : "";
    return `${element.tagName.toLowerCase()}${id}${cls}${name ? ` — ${name}` : ""}`;
}

function countNodes(element) {
    return element.getElementsByTagName("*").length;
}

function print(r) {
    console.group("%cLazopt insert test", "color: #fff; background: #7a3cff; padding: 1px 4px; border-radius: 3px");
    console.log(`DOM-узлов: ${r.domNodes}; полный пересчёт стилей: ${r.fullStyleRecalc} мс`);
    console.log(`Вставка пустого div: ${r.baseline.total} мс (стили ${r.baseline.style}, раскладка ${r.baseline.layout})`);
    console.table(r.byElement);
    console.groupEnd();
}
