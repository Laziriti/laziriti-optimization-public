/** Переносит только адресованные этому окну переменные темы из insertRule в inline CSS. */
export class LocalItemTheme {
    #element;
    #parser;
    #owned = new Map();

    constructor(element) {
        this.#element = element;
        this.#parser = new element.ownerDocument.defaultView.CSSStyleSheet();
    }

    apply(stylesheet, run) {
        const next = new Map();
        const descriptor = Object.getOwnPropertyDescriptor(stylesheet, "insertRule");
        const original = stylesheet.insertRule;
        const local = this;
        const wrapped = function(text, index) {
            const declarations = local.#read(text);
            if (!declarations) return original.call(this, text, index);
            // Tidy вставляет каждое правило в начало: первое вставленное имеет больший приоритет.
            for (const [name, value] of declarations) if (!next.has(name)) next.set(name, value);
            return 0;
        };
        Object.defineProperty(stylesheet, "insertRule", { configurable: true, writable: true, value: wrapped });
        let result;
        try {
            result = run();
        } finally {
            if (stylesheet.insertRule === wrapped) {
                if (descriptor) Object.defineProperty(stylesheet, "insertRule", descriptor);
                else delete stylesheet.insertRule;
            }
        }
        const style = this.#element.style;
        for (const [name, previous] of this.#owned) {
            if (next.has(name)) continue;
            if (style.getPropertyValue(name) === previous.value && style.getPropertyPriority(name) === previous.priority) {
                style.removeProperty(name);
            }
            this.#owned.delete(name);
        }
        for (const [name, property] of next) {
            const owned = this.#owned.get(name);
            if (owned && (style.getPropertyValue(name) !== owned.value || style.getPropertyPriority(name) !== owned.priority)) {
                this.#owned.delete(name);
            }
            // Уже существующая inline-переменная и штатно была бы сильнее правила темы Tidy.
            if (!this.#owned.has(name) && style.getPropertyValue(name)) continue;
            style.setProperty(name, property.value, property.priority);
            this.#owned.set(name, property);
        }
        return result;
    }

    #read(text) {
        try {
            this.#parser.replaceSync(text);
            if (this.#parser.cssRules.length !== 1) return null;
            const layer = this.#parser.cssRules[0];
            if (layer.name !== "modules" || layer.cssRules?.length !== 1) return null;
            const rule = layer.cssRules[0];
            if (rule.selectorText !== `#${this.#element.id}` || !rule.style) return null;
            const declarations = new Map();
            for (const name of rule.style) {
                if (name.startsWith("--tidy5e-sheet-sheet-setting-")) continue;
                if (!name.startsWith("--t5e-")) return null;
                declarations.set(name, { value: rule.style.getPropertyValue(name), priority: rule.style.getPropertyPriority(name) });
            }
            return declarations.size ? declarations : null;
        } catch {
            // Неизвестный формат проходит в исходный insertRule без изменений.
            return null;
        }
    }

    restore() {
        const style = this.#element.style;
        for (const [name, property] of this.#owned) {
            if (style.getPropertyValue(name) === property.value && style.getPropertyPriority(name) === property.priority) {
                style.removeProperty(name);
            }
        }
        this.#owned.clear();
    }
}
