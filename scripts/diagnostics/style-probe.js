import { round, median, withRulesDisabled, styleSheetLabel } from "./utils.js";

/**
 * Style Probe — замер стоимости пересчёта стилей при вставке окна в документ.
 *
 * Вставляет невидимый div с классами окна и принудительно считает раскладку,
 * затем повторяет замер, временно отключая правила с «широким» :has()
 * (body:has(...), #interface:has(...) и т.п.) — по одной таблице стилей за раз.
 * Отключение — подмена selectorText на не совпадающий ни с чем селектор;
 * исходный текст восстанавливается синхронно в finally.
 *
 * CSS модулей и систем Foundry подключает через @import внутри <style>,
 * поэтому вложенные таблицы обходятся рекурсивно.
 *
 *   game.modules.get("laziriti-optimization").api.profiler.styleTest()
 */

const WINDOW_CLASSES = ["application", "themed", "theme-dark", "theme-light", "expanded", "collapsed", "active"];

export function styleTest({ runs = 5 } = {}) {
    const sheets = collectHasSheets();
    const all = WINDOW_CLASSES.join(" ");

    const result = {
        domNodes: document.getElementsByTagName("*").length,
        openWindows: [...foundry.applications.instances.values()].filter(app => app.rendered && app.hasFrame).length,
        styleSheets: countSheets(),
        // Эталон: пересчёт стилей всего документа (класс на body).
        fullRecalc: measureFullRecalc(runs),
        // Пустой div без классов — нижняя граница.
        plain: measure("", runs),
        // Типичное окно.
        window: measure("application themed theme-dark", runs),
        allClasses: measure(all, runs),
        byClass: {},
        bySheet: [],
        selectors: []
    };

    for (const cls of WINDOW_CLASSES) result.byClass[cls] = measure(cls, runs);

    for (const { name, rules } of sheets) {
        const ms = withRulesDisabled(rules, () => measure(all, runs));
        result.bySheet.push({ sheet: name, hasRules: rules.length, withoutRules: ms, saved: round(result.allClasses - ms) });
        for (const rule of rules) result.selectors.push({ sheet: name, selector: rule.selectorText });
    }

    if (sheets.length) {
        result.withoutAllHas = withRulesDisabled(sheets.flatMap(s => s.rules), () => measure(all, runs));
    }

    result.bySheet.sort((a, b) => b.saved - a.saved);
    print(result);
    return result;
}

function measureFullRecalc(runs) {
    const times = [];
    for (let i = 0; i < runs; i++) {
        void document.body.offsetHeight;
        const t0 = performance.now();
        document.body.classList.toggle("lazopt-style-probe");
        void document.body.offsetHeight;
        times.push(performance.now() - t0);
    }
    document.body.classList.remove("lazopt-style-probe");
    void document.body.offsetHeight;
    return median(times);
}

/** Медиана времени «вставить элемент → принудительная раскладка». */
function measure(className, runs) {
    const times = [];
    for (let i = 0; i < runs; i++) {
        const element = document.createElement("div");
        element.className = className;
        element.style.cssText = "position: fixed; left: -9999px; top: 0; width: 10px; height: 10px;";

        void document.body.offsetHeight;
        const t0 = performance.now();
        document.body.append(element);
        void element.offsetHeight;
        times.push(performance.now() - t0);

        element.remove();
        void document.body.offsetHeight;
    }
    return median(times);
}

/** Правила с широким :has(), сгруппированные по таблицам стилей (включая @import). */
function collectHasSheets() {
    const found = new Map();
    for (const sheet of document.styleSheets) walkSheet(sheet, found);
    return [...found.entries()].map(([name, rules]) => ({ name, rules }));
}

function walkSheet(sheet, found) {
    let rules;
    try {
        rules = sheet.cssRules;
    } catch {
        return; // чужой origin — правила недоступны
    }
    walk(rules, sheetName(sheet), found);
}

function walk(rules, name, found) {
    for (const rule of rules ?? []) {
        if (rule.styleSheet) {
            walkSheet(rule.styleSheet, found); // @import
            continue;
        }
        if (rule.selectorText && splitSelectors(rule.selectorText).some(isWideHas)) {
            if (!found.has(name)) found.set(name, []);
            found.get(name).push(rule);
        }
        if (rule.cssRules?.length) walk(rule.cssRules, name, found);
    }
}

function countSheets() {
    let count = 0;
    const visit = sheet => {
        count++;
        let rules;
        try {
            rules = sheet.cssRules;
        } catch {
            return;
        }
        for (const rule of rules) if (rule.styleSheet) visit(rule.styleSheet);
    };
    for (const sheet of document.styleSheets) visit(sheet);
    return count;
}

/** :has() в первом составном селекторе — его субъект где-то наверху дерева. */
function isWideHas(selector) {
    const index = selector.indexOf(":has(");
    if (index < 0) return false;
    const head = selector.slice(0, index);
    return !/[\s>+~]/.test(head.trim()) && /^(html|body|:root|#[\w-]+|\.[\w-]+)/.test(head.trim() || "*");
}

/** Разбить список селекторов по запятым верхнего уровня. */
function splitSelectors(text) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === "," && depth === 0) {
            parts.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    parts.push(text.slice(start).trim());
    return parts;
}

function sheetName(sheet) {
    const href = sheet.href ?? sheet.ownerNode?.getAttribute?.("href");
    if (!href && sheet.ownerRule?.href) return sheetName({ href: sheet.ownerRule.href });
    return styleSheetLabel(href, sheet.ownerNode?.id);
}

function print(r) {
    console.group("%cLazopt style test", "color: #fff; background: #7a3cff; padding: 1px 4px; border-radius: 3px");
    console.log(`DOM-узлов: ${r.domNodes}, открытых окон: ${r.openWindows}, таблиц стилей: ${r.styleSheets}`);
    console.log(`Полный пересчёт стилей документа: ${r.fullRecalc} мс`);
    console.log(`Вставка пустого div: ${r.plain} мс; div окна: ${r.window} мс; со всеми классами: ${r.allClasses} мс`);
    if (r.withoutAllHas !== undefined) console.log(`Со всеми классами, но без таблиц с широким :has(): ${r.withoutAllHas} мс`);
    console.log("По классам (мс):", r.byClass);
    if (r.bySheet.length) console.table(r.bySheet);
    if (r.selectors.length) console.table(r.selectors);
    console.groupEnd();
}
