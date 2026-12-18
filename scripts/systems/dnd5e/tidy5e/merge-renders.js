import { Tidy5eFeature, TIDY_MODULE_ID } from "./common.js";

/** renderContext объединённой перерисовки: «причина неизвестна, обновить всё». */
const MERGED_CONTEXT = "laziritiMergedRender";

/** Ключи параметров, при которых перерисовки безопасно сливать (остальные — фокус, части, позиция — пропускаем как есть). */
const MERGEABLE_KEYS = new Set(["force", "renderContext", "renderData", "tidy"]);

/**
 * Мерж перерисовок листов Tidy 5e.
 *
 * ApplicationV2 выстраивает вызовы render() в очередь, и каждый проходит весь цикл заново,
 * включая тяжёлый _prepareContext. Автоматизации (боевые модули, макросы, массовые правки)
 * шлют десятки обновлений подряд — лист честно перерисовывается столько же раз. Здесь пока
 * идёт перерисовка, все новые запросы сливаются в один: после её завершения лист рисуется
 * ещё раз, уже с актуальными данными. Промис каждого запроса завершается вместе с этой
 * итоговой перерисовкой.
 *
 * Сливаются только обычные обновления (без force, parts, position и т. п.). Если слиты
 * несколько запросов, renderContext итоговой перерисовки — «неизвестно» (данные отдельных
 * запросов теряются); из запросов Tidy «мягкая» перерисовка (soft) остаётся мягкой, только
 * если мягкими были все.
 *
 * Дополнительно: свёрнутое окно не перерисовывается вовсе, лист обновляется при разворачивании.
 */
export class Tidy5eMergeRenders extends Tidy5eFeature {
    static id = "tidy5eMergeRenders";
    static icon = "fa-solid fa-code-merge";

    static defineSettings() {
        const { BooleanField } = foundry.data.fields;
        return {
            deferMinimized: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    /** @type {WeakMap<object, SheetState>} */
    #states = new WeakMap();

    /** Листы, у которых что-то отложено: при выключении фичи их надо дорисовать. */
    #touched = new Set();

    onEnable() {
        const classes = this.#sheetClasses();
        if (!classes.length) throw new Error(`${TIDY_MODULE_ID}: sheet classes not found in CONFIG.TIDY5E`);

        // Выполняется последним (очистка идёт в обратном порядке): когда методы уже возвращены.
        this.onCleanup(() => this.#settleAll());

        const feature = this;

        for (const Sheet of classes) {
            const proto = Sheet.prototype;

            this.patch(proto, "render", original => function(options = {}, extra = {}) {
                return feature.#render(this, original, options, extra);
            });

            this.patch(proto, "close", original => function(...args) {
                feature.#drop(this);
                return original.apply(this, args);
            });

            this.patch(proto, "maximize", original => async function(...args) {
                const result = await original.apply(this, args);
                feature.#renderDeferred(this);
                return result;
            });
        }
    }

    /**
     * Классы листов Tidy 5e без наследников друг друга: подкласс получает обёртку от родителя.
     * Двойная обёртка зависла бы — внутренняя ждала бы завершения внешней.
     */
    #sheetClasses() {
        const { actor = {}, item = {} } = CONFIG.TIDY5E?.applications ?? {};
        const all = [...new Set([...Object.values(actor), ...Object.values(item)])]
            .filter(Sheet => typeof Sheet?.prototype?.render === "function");
        return all.filter(Sheet => !all.some(other => (other !== Sheet) && (Sheet.prototype instanceof other)));
    }

    #state(sheet) {
        let state = this.#states.get(sheet);
        if (!state) {
            state = { running: 0, entering: false, pending: null, dirty: false };
            this.#states.set(sheet, state);
        }
        return state;
    }

    /* ---------------------------------------------------- */

    #render(sheet, original, options, extra) {
        // Обёртку могли не суметь снять (поверх неё чужая) — тогда она должна быть прозрачной.
        if (!this.active) return original.call(sheet, options, extra);

        const state = this.#state(sheet);
        const args = [options, extra];

        // Повторный вход из самого render (обёртка родителя поверх своей) и всё необычное — без изменений.
        const normalized = normalizeOptions(options, extra);
        if (state.entering || !sheet.rendered || !isMergeable(normalized)) {
            return this.#run(sheet, original, state, args);
        }

        if (this.config.deferMinimized && sheet.minimized) {
            state.dirty = true;
            this.#touched.add(sheet);
            return Promise.resolve(sheet);
        }

        if (!state.running) return this.#run(sheet, original, state, args);

        if (state.pending) {
            state.pending.count++;
            state.pending.soft &&= isSoft(normalized);
            return state.pending.promise;
        }

        const { promise, resolve, reject } = Promise.withResolvers();
        state.pending = { args, count: 1, soft: isSoft(normalized), promise, resolve, reject };
        this.#touched.add(sheet);
        return promise;
    }

    /** Вызвать настоящий render и учесть его как «идущий»; по завершении запустить отложенный. */
    #run(sheet, original, state, args) {
        state.running++;

        let promise;
        state.entering = true;
        try {
            promise = original.apply(sheet, args);
        } catch (error) {
            state.running--;
            throw error;
        } finally {
            state.entering = false;
        }

        // Своя обёртка, а не .then на исходном промисе: ошибка так и остаётся у вызывающего.
        return (async () => {
            try {
                return await promise;
            } finally {
                state.running--;
                if (!state.running) this.#flush(sheet, original, state);
            }
        })();
    }

    #flush(sheet, original, state) {
        const pending = state.pending;
        if (!pending) return;

        state.pending = null;
        this.#touched.delete(sheet);

        if (!sheet.rendered) {
            pending.resolve(sheet);
            return;
        }

        const args = (pending.count === 1)
            ? pending.args
            : [{ renderContext: MERGED_CONTEXT, ...(pending.soft ? { tidy: { soft: true } } : {}) }, {}];

        this.#run(sheet, original, state, args).then(pending.resolve, pending.reject);
    }

    /** Окно разворачивается — рисуем то, что пропустили, пока оно было свёрнуто. */
    #renderDeferred(sheet) {
        const state = this.#states.get(sheet);
        if (!state?.dirty || !this.active) return;

        state.dirty = false;
        if (!state.pending) this.#touched.delete(sheet);
        if (sheet.rendered) sheet.render();
    }

    /** Лист закрывается — отложенное уже не нужно. */
    #drop(sheet) {
        const state = this.#states.get(sheet);
        if (!state) return;

        state.dirty = false;
        if (state.pending) {
            state.pending.resolve(sheet);
            state.pending = null;
        }
        this.#touched.delete(sheet);
    }

    /** Фича выключается: дорисовываем отложенное обычным render. */
    #settleAll() {
        for (const sheet of this.#touched) {
            const state = this.#states.get(sheet);
            const pending = state?.pending;

            if (state) {
                state.pending = null;
                state.dirty = false;
            }

            if (!sheet.rendered) {
                pending?.resolve(sheet);
                continue;
            }

            const result = sheet.render();
            if (pending) result.then(pending.resolve, pending.reject);
        }
        this.#touched.clear();
    }
}

/**
 * @typedef {object} SheetState
 * @property {number} running      сколько вызовов настоящего render сейчас выполняется
 * @property {boolean} entering    идёт синхронная часть настоящего render
 * @property {object|null} pending отложенная перерисовка (одна на лист)
 * @property {boolean} dirty       перерисовка пропущена, пока окно свёрнуто
 */

/** Привести оба вида вызова — render(force, options) и render(options) — к одному объекту. */
function normalizeOptions(options, extra) {
    return (typeof options === "boolean") ? { ...extra, force: options } : { ...options };
}

function isSoft(options) {
    return Boolean(options.tidy?.soft);
}

function isMergeable(options) {
    if (options.force) return false;
    if (Object.keys(options).some(key => !MERGEABLE_KEYS.has(key))) return false;
    if (options.tidy && Object.keys(options.tidy).some(key => key !== "soft")) return false;

    // Чужие обновления пользователя Tidy отбрасывает сам — они не должны подменить настоящий запрос.
    if ((options.renderContext === "updateUser") && !options.renderData?.flags?.[TIDY_MODULE_ID]) return false;

    return true;
}
