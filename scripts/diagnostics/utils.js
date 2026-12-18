/** Округление времени до десятых миллисекунды. */
export function round(ms) {
    return Math.round(ms * 10) / 10;
}

/** Верхняя медиана замеров с округлением; сортирует исходный массив. */
export function median(times) {
    times.sort((a, b) => a - b);
    return round(times[Math.floor(times.length / 2)]);
}

/** Синхронно выполнить замер с выключенными правилами и вернуть селекторы даже при ошибке. */
export function withRulesDisabled(rules, fn) {
    const originals = rules.map(rule => rule.selectorText);
    try {
        for (const rule of rules) rule.selectorText = ":not(*)";
        return fn();
    } finally {
        rules.forEach((rule, i) => {
            rule.selectorText = originals[i];
        });
    }
}

/** Короткая подпись таблицы стилей; префикс ядра зависит от отчёта. */
export function styleSheetLabel(href, inlineId, corePrefix = "") {
    if (!href) return `<style>${inlineId ? `#${inlineId}` : ""}`;
    const match = href.match(/((?:modules|systems)\/[^/]+)\/.*?([^/?#]+)(?:[?#].*)?$/);
    return match ? `${match[1]}/…/${match[2]}` : `${corePrefix}${href.split(/[?#]/)[0].split("/").pop()}`;
}
