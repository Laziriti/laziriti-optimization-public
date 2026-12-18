// Метаданные нужны, пока обёртку удерживает другой патч или обработчик события.
const patches = new WeakMap();

/** Установить обёртку и вернуть функцию её снятия. */
export function wrapMethod(target, name, make) {
    const original = target[name];
    const replacement = make(original);
    const patch = { target, name, original, own: Object.hasOwn(target, name), active: true };

    function wrapped(...args) {
        return (patch.active ? replacement : original)?.apply(this, args);
    }

    target[name] = wrapped;
    patches.set(wrapped, patch);

    return () => {
        patch.active = false;
        if (target[name] !== wrapped) return;

        let current = patch;
        while (current.own) {
            const previous = patches.get(current.original);
            if (!previous || previous.active || previous.target !== target || previous.name !== name) break;
            current = previous;
        }
        if (current.own) target[name] = current.original;
        else delete target[name];
    };
}
