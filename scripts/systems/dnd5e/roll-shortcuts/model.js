export const SHORTCUTS_I18N = "LAZOPT.Features.dnd5eRollShortcuts";
export const ENABLED_KEY = "dnd5eRollShortcuts.enabled";
export const MODIFIERS_KEY = "dnd5eRollShortcuts.modifiers";
export const DEFAULT_COLOR = "#52647a";

export function modifierColor(value) {
    return /^#[0-9a-f]{6}$/i.test(value ?? "") ? value.toLowerCase() : DEFAULT_COLOR;
}

/** Контрастный текст для произвольного цвета, выбранного мастером. */
export function styleModifier(element, color) {
    color = modifierColor(color);
    const rgb = [1, 3, 5].map(index => {
        const channel = parseInt(color.slice(index, index + 2), 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    element.style.setProperty("--lazopt-modifier-color", color);
    element.style.setProperty("--lazopt-modifier-text", luminance > 0.179 ? "#000000" : "#ffffff");
}

/** Выделенные слагаемые принадлежат одному полю одного окна, а не всему клиенту. */
export class ModifierSelection {
    value = "";
    #ranges = new Map();

    has(key) { return this.#ranges.has(key); }

    /** Ручные правки сдвигают диапазоны; изменённое вручную слагаемое становится обычным текстом. */
    sync(value) {
        if (value === this.value) return;
        const previous = Array.from(this.#ranges, ([key, range]) => {
            const term = this.value.slice(range.start, range.end);
            return [key, term, this.value.indexOf(term) === this.value.lastIndexOf(term)];
        });
        let start = 0;
        while (start < value.length && start < this.value.length && value[start] === this.value[start]) start++;
        let oldEnd = this.value.length;
        let newEnd = value.length;
        while (oldEnd > start && newEnd > start && this.value[oldEnd - 1] === value[newEnd - 1]) {
            oldEnd--;
            newEnd--;
        }
        this.#replace(start, oldEnd, value.slice(start, newEnd));
        // За время ввода могли измениться обе стороны от слагаемого.
        // Однозначно сохранившийся текст позволяет восстановить его диапазон.
        for (const [key, term, unique] of previous) {
            if (this.#ranges.has(key) || !unique) continue;
            const position = value.indexOf(term);
            if (position < 0 || value.indexOf(term, position + 1) >= 0) continue;
            this.#ranges.set(key, { start: position, end: position + term.length });
        }
        for (const [key, range] of this.#ranges) {
            // Если пользователь заменил знак перед слагаемым, это уже ручная формула.
            if (range.start && value.slice(range.start - 3, range.start) !== " + ") this.#ranges.delete(key);
            const suffix = value.slice(range.end).trim();
            if (suffix && !/^[+-]/.test(suffix)) this.#ranges.delete(key);
        }
    }

    toggle(key, formula) {
        const range = this.#ranges.get(key);
        if (range) {
            this.#ranges.delete(key);
            let { start, end } = range;
            if (this.value.slice(start - 3, start) === " + ") start -= 3;
            else if (this.value.slice(end, end + 3) === " + ") end += 3;
            this.#replace(start, end, "");
        } else {
            if (!this.value.trim()) this.value = "";
            const prefix = this.value.trim() ? " + " : "";
            const term = `(${formula.trim().replace(/^\+\s*/, "")})`;
            const start = this.value.length + prefix.length;
            this.value += prefix + term;
            this.#ranges.set(key, { start, end: this.value.length });
        }
        return this.value;
    }

    #replace(start, end, text) {
        const shift = text.length - (end - start);
        for (const [key, range] of this.#ranges) {
            if (range.end <= start) continue;
            if (range.start >= end) {
                range.start += shift;
                range.end += shift;
            } else this.#ranges.delete(key);
        }
        this.value = this.value.slice(0, start) + text + this.value.slice(end);
    }
}

/** Пустые строки редактора пропускаются; частично заполненные требуют исправления. */
export function prepareModifiers(rows, validate) {
    const modifiers = [];
    for (const [index, row] of rows.entries()) {
        const name = String(row.name ?? "").trim();
        const formula = String(row.formula ?? "").trim();
        if (!name && !formula) continue;
        if (!name || !formula || !validate(formula)) return { invalidRow: index + 1 };
        modifiers.push({ name, formula, color: modifierColor(row.color) });
    }
    return { modifiers };
}
