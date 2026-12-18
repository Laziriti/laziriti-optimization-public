/** Временно исключает оформление токенов из рендера, сохраняя исходные значения. */
export class TokenDecorations {
    #saved = new Map();

    hide(tokens) {
        for (const token of tokens) {
            for (const key of ["bars", "nameplate", "tooltip", "effects", "levelIndicator"]) {
                const object = token[key];
                if (!object || object.destroyed) continue;
                // false бывает временным состоянием асинхронной сборки effects.
                // Не запоминаем его: после сборки скрываем уже готовый контейнер.
                if (!this.#saved.has(object)) {
                    if (!object.renderable) continue;
                    this.#saved.set(object, object.renderable);
                }
                object.renderable = false;
            }
        }
    }

    restore() {
        for (const [object, renderable] of this.#saved) {
            if (!object.destroyed && object.renderable === false) object.renderable = renderable;
        }
        this.#saved.clear();
    }
}
