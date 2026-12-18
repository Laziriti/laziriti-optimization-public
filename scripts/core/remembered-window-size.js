import { MODULE_ID } from "../constants.js";

function validSize(size) {
    return [size?.width, size?.height].every(value => Number.isFinite(value) && value > 0);
}

/** Запоминает ручной размер основного окна со стабильным id. */
export function RememberedWindowSize(Base) {
    return class RememberedSizeApplication extends Base {
        #gesture = null;

        get #sizeKey() {
            return `${MODULE_ID}.windowSize.${this.id}`;
        }

        _getRememberedWindowSize() {
            try {
                const size = JSON.parse(localStorage.getItem(this.#sizeKey));
                return validSize(size) ? size : null;
            } catch {
                return null;
            }
        }

        _canRememberWindowSize() {
            return !this.minimized;
        }

        _configureRenderOptions(options) {
            if (options.isFirstRender && !options.window?.detached && !options.window?.windowId) {
                const size = this._getRememberedWindowSize();
                if (validSize(size)) {
                    const { width, height } = size;
                    // Ядро применит ограничения экрана. Числовые размеры также отключают сброс до auto при перерисовке.
                    Object.assign(this.options.position, { width, height });
                    options.position = { width, height, ...options.position };
                }
            }
            super._configureRenderOptions(options);
        }

        _attachFrameListeners() {
            super._attachFrameListeners();
            this.element.querySelector(":scope > .window-resize-handle")?.addEventListener(
                "pointerdown", event => this.#startResize(event), { capture: true }
            );
        }

        _tearDown(options) {
            this.#gesture?.abort();
            this.#gesture = null;
            super._tearDown(options);
        }

        #startResize(event) {
            const element = this.element;
            if (event.button !== 0 || !event.isPrimary || element.ownerDocument !== document
                || !this._canRememberWindowSize()) return;

            this.#gesture?.abort();
            const gesture = this.#gesture = new AbortController();
            const { pointerId, clientX, clientY } = event;
            const { offsetWidth, offsetHeight } = element;
            const listener = { signal: gesture.signal, capture: true };
            const host = document.defaultView;
            let moved = false;
            const finish = () => {
                gesture.abort();
                this.#gesture = null;
            };

            host.addEventListener("pointermove", move => {
                if (move.pointerId === pointerId && (move.clientX !== clientX || move.clientY !== clientY)) moved = true;
            }, listener);
            host.addEventListener("pointerup", end => {
                if (end.pointerId !== pointerId) return;
                finish();
                if (!moved || !this.rendered || element.ownerDocument !== document || !this._canRememberWindowSize()
                    || (element.offsetWidth === offsetWidth && element.offsetHeight === offsetHeight)) return;
                const { width, height } = this.position;
                if (!validSize({ width, height })) return;
                try {
                    localStorage.setItem(this.#sizeKey, JSON.stringify({ width, height }));
                } catch {
                    // Окно работает и при недоступном хранилище.
                }
            }, listener);
            host.addEventListener("pointercancel", end => {
                if (end.pointerId === pointerId) finish();
            }, listener);
            host.addEventListener("blur", finish, { signal: gesture.signal });
            host.addEventListener("resize", finish, { signal: gesture.signal });
        }
    };
}
