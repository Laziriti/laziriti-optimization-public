/** Масштаб размеров окон относительно стандартного корневого шрифта 16px. */
export function interfaceScale() {
    const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return Math.max(rootSize / 16, 1);
}
