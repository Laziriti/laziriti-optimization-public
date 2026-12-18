/** Задаёт известные размеры до вставки в DOM, не читая геометрию и не заменяя расчёт ядра. */
export function primeInitialSize(element, position) {
    if (!element?.style) return;
    const view = element.ownerDocument?.defaultView;
    // Заведомо большие окна оставляем ядру: ранние размеры могут создать полосы прокрутки.
    if (view && ((position?.width > view.innerWidth) || (position?.height > view.innerHeight))) return;
    for (const dimension of ["width", "height"]) {
        const value = position?.[dimension];
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
        if (!element.style[dimension]) element.style[dimension] = `${value}px`;
    }
}
