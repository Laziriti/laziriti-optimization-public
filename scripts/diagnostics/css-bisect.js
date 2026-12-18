import { round, withRulesDisabled, styleSheetLabel } from "./utils.js";
import { measureInsert } from "./insert-probe.js";

/**
 * CSS Bisect — поиск CSS-правил, из-за которых вставка любого элемента
 * пересчитывает стили всей страницы.
 *
 *   1. все правила выключены → убедиться, что дело в CSS;
 *   2. выключать CSS по модулям → найти модуль;
 *   3. внутри самого дорогого файла делить правила пополам → найти правило.
 *
 * «Выключение» — подмена selectorText на :not(*); исходный текст
 * восстанавливается в finally, страница возвращается в прежнее состояние.
 *
 *   game.modules.get("laziriti-optimization").api.profiler.cssBisect()
 */

/** Правило «стоит внимания», если его выключение экономит не меньше этой доли. */
const SIGNIFICANT = 0.2;

export function cssBisect({ runs = 3, maxSteps = 40 } = {}) {
    const started = performance.now();
    const sheets = collectSheets();
    const allRules = sheets.flatMap(s => s.rules);

    // Сравниваем только время стилей: без CSS меняется раскладка всей страницы,
    // и общее время перестаёт что-либо говорить о пересчёте стилей.
    const measure = () => measureInsert(runs).style;
    const baseline = measure();
    const allOff = withOff(allRules, measure);

    const result = {
        baseline,
        allCssOff: allOff,
        rules: allRules.length,
        sheets: sheets.length,
        byGroup: [],
        bySheet: [],
        culprits: [],
        note: ""
    };

    const potential = baseline - allOff;
    if (potential < baseline * 0.5) {
        result.note = "Даже без CSS вставка дорогая — дело не в правилах стилей.";
        return finish(result, started);
    }

    // Модули (и ядро) по отдельности.
    const groups = groupBy(sheets, s => s.group);
    for (const [group, list] of groups) {
        const rules = list.flatMap(s => s.rules);
        const ms = withOff(rules, measure);
        result.byGroup.push({ group, sheets: list.length, rules: rules.length, without: ms, saved: round(baseline - ms) });
    }
    result.byGroup.sort((a, b) => b.saved - a.saved);

    const topGroup = result.byGroup[0];
    if (!topGroup || topGroup.saved < potential * SIGNIFICANT) {
        result.note = "Ни один модуль в одиночку не даёт заметной экономии — вклад распределён между несколькими.";
        return finish(result, started);
    }

    // Файлы внутри модуля.
    for (const sheet of groups.get(topGroup.group)) {
        const ms = withOff(sheet.rules, measure);
        result.bySheet.push({ sheet: sheet.name, rules: sheet.rules.length, without: ms, saved: round(baseline - ms) });
    }
    result.bySheet.sort((a, b) => b.saved - a.saved);

    const topSheet = sheets.find(s => s.name === result.bySheet[0].sheet);

    // Деление правил пополам.
    let candidates = topSheet.rules;
    let steps = 0;
    while (candidates.length > 1 && steps < maxSteps) {
        steps++;
        const half = Math.ceil(candidates.length / 2);
        const a = candidates.slice(0, half);
        const b = candidates.slice(half);
        const savedA = baseline - withOff(a, measure);
        const savedB = baseline - withOff(b, measure);

        if (Math.max(savedA, savedB) < potential * SIGNIFICANT) {
            result.note = `Деление остановлено на ${candidates.length} правилах: эффект даёт только их сочетание.`;
            break;
        }
        candidates = savedA >= savedB ? a : b;
    }

    for (const rule of candidates.slice(0, 20)) {
        const ms = withOff([rule], measure);
        result.culprits.push({
            sheet: topSheet.name,
            selector: rule.selectorText,
            context: ruleContext(rule),
            saved: round(baseline - ms)
        });
    }

    return finish(result, started);
}

/* ---------------------------------------------------- */

function withOff(rules, fn) {
    try {
        return withRulesDisabled(rules, fn);
    } finally {
        void document.body.offsetHeight;
    }
}

/** Все стилевые правила верхнего уровня (вложенные выключаются вместе с родителем). */
function collectSheets() {
    const sheets = [];
    const visit = sheet => {
        let rules;
        try {
            rules = sheet.cssRules;
        } catch {
            return; // чужой origin
        }
        const own = [];
        const walk = list => {
            for (const rule of list) {
                if (rule.styleSheet) visit(rule.styleSheet); // @import
                else if (rule.selectorText !== undefined && rule.constructor.name === "CSSStyleRule") own.push(rule);
                else if (rule.cssRules?.length) walk(rule.cssRules); // @media, @layer, @supports, @container
            }
        };
        walk(rules);
        if (own.length) {
            const name = sheetName(sheet);
            sheets.push({ name, group: name.split("/…/")[0], rules: own });
        }
    };
    for (const sheet of document.styleSheets) visit(sheet);
    return sheets;
}

function sheetName(sheet) {
    const href = sheet.href ?? sheet.ownerRule?.href ?? sheet.ownerNode?.getAttribute?.("href");
    return styleSheetLabel(href, sheet.ownerNode?.id, "core/…/");
}

/** @media / @layer / @container, внутри которых лежит правило. */
function ruleContext(rule) {
    const parts = [];
    for (let parent = rule.parentRule; parent; parent = parent.parentRule) {
        parts.unshift(parent.cssText.slice(0, parent.cssText.indexOf("{")).trim());
    }
    return parts.join(" › ");
}

function groupBy(list, key) {
    const map = new Map();
    for (const item of list) {
        const k = key(item);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(item);
    }
    return map;
}

function finish(result, started) {
    result.seconds = round((performance.now() - started) / 1000);
    console.group("%cLazopt CSS bisect", "color: #fff; background: #7a3cff; padding: 1px 4px; border-radius: 3px");
    console.log(`Стили при вставке: ${result.baseline} мс; без всего CSS: ${result.allCssOff} мс; правил: ${result.rules}, таблиц: ${result.sheets}`);
    if (result.note) console.warn(result.note);
    if (result.byGroup.length) console.table(result.byGroup.slice(0, 15));
    if (result.bySheet.length) console.table(result.bySheet);
    if (result.culprits.length) console.table(result.culprits);
    console.groupEnd();
    result.byGroup = result.byGroup.slice(0, 15);
    return result;
}
