import { round } from "../../diagnostics/utils.js";
import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

/** Методы ApplicationV2, время которых меряется по отдельности. */
const V2_PHASES = [
    "_canRender", "_configureRenderOptions", "_preFirstRender", "_preRender",
    "_prepareContext", "_preparePartContext", "_renderHTML", "_replaceHTML",
    "_renderFrame", "_renderFrameButtons", "_attachFrameListeners", "_updateFrame",
    "_insertElement", "_onFirstRender", "_onRender", "_postRender", "setPosition", "_updatePosition",
    // В Tidy монтаж шапки и тема могут обходить обычные фазы HTML.
    "_createComponent", "_createAdditionalComponents", "applyTidyTheming"
];

/** То же для старых окон (ApplicationV1). */
const V1_PHASES = ["getData", "_renderInner", "_replaceHTML", "_injectHTML", "activateListeners"];

const MAX_RECORDS = 200;
const MAX_FRAMES = 300;

/** Сколько ждать после рендера, чтобы браузер отрисовал окно и прислал long-animation-frame. */
const SETTLE_DELAY = 250;

/**
 * Render Profiler — диагностика лагов при открытии окон.
 *
 * Ничего не оптимизирует и не меняет поведение: только меряет каждый рендер
 * окна (листы, предметы, диалоги) по фазам, хукам модулей, enrichHTML
 * и длинным кадрам браузера (Long Animation Frames API, Chromium).
 * Интервал до второго rAF — не чистое время отрисовки окна.
 *
 * Медленные рендеры пишутся в консоль; сводка и экспорт — через API:
 *   game.modules.get("laziriti-optimization").api.profiler.report()
 *   game.modules.get("laziriti-optimization").api.profiler.copy()
 */
export class RenderProfiler extends Feature {
    static id = "renderProfiler";
    static section = "diagnostics";
    static icon = "fa-solid fa-stopwatch";
    static kind = "diagnostic";
    static defaultEnabled = false;

    static defineSettings() {
        const { BooleanField, NumberField } = foundry.data.fields;
        return {
            threshold: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 0, max: 2000, step: 10, initial: 50
                }),
                default: 50
            },
            includeUpdates: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    /** @type {object[]} завершённые замеры */
    records = [];

    /** @type {Map<object, object[]>} окно → очередь его рендеров (семафор выполняет их по порядку) */
    #queues = new Map();

    /** @type {Set<object>} рендеры, которые сейчас выполняются */
    #inFlight = new Set();

    /** @type {Map<object, {name: string, wrapped: Function, original: Function, hadOwn: boolean}[]>} */
    #instancePatches = new Map();

    /** @type {PerformanceEntry[]} */
    #frames = [];

    #nextId = 1;

    onEnable() {
        const { ApplicationV2 } = foundry.applications.api;
        this.#patchMethod(ApplicationV2.prototype, "render", original => this.#wrapRenderV2(original));

        const ApplicationV1 = foundry.appv1?.api?.Application;
        if (ApplicationV1) {
            this.#patchMethod(ApplicationV1.prototype, "_render", original => this.#wrapRenderV1(original));
        }

        this.#patchMethod(Hooks, "callAll", original => this.#wrapCallAll(original));

        const editor = CONFIG.ux?.TextEditor ?? foundry.applications.ux.TextEditor;
        this.#patchMethod(editor, "enrichHTML", original => this.#wrapEnrich(original));

        this.#observeFrames();

        // Закрытое окно больше не меряем — снимаем обёртки с экземпляра.
        this.hook("closeApplicationV2", app => this.#unpatchInstance(app));
        this.hook("closeApplication", app => this.#unpatchInstance(app));

        log.info("Render profiler enabled: slow renders are logged to console");
    }

    onDisable() {
        for (const app of [...this.#instancePatches.keys()]) this.#unpatchInstance(app);
        this.#queues.clear();
        this.#inFlight.clear();
        this.#frames = [];
    }

    /* ---------------------------------------------------- */
    /*  Патчи (полностью откатываются при выключении)        */
    /* ---------------------------------------------------- */

    #patchMethod(target, name, factory) {
        const hadOwn = Object.hasOwn(target, name);
        const original = target[name];
        const wrapped = factory(original);
        target[name] = wrapped;

        this.onCleanup(() => {
            // Чужую обёртку, установленную поверх нашей, не трогаем.
            if (target[name] !== wrapped) {
                log.warn(`Render profiler: ${name} was re-wrapped by someone else, leaving as is`);
                return;
            }
            if (hadOwn) target[name] = original;
            else delete target[name];
        });
    }

    /** Обернуть фазы рендера на конкретном экземпляре (прототипы классов не трогаем). */
    #patchInstance(app, phases) {
        if (this.#instancePatches.has(app)) return;

        const feature = this;
        const patches = [];
        for (const name of phases) {
            const original = app[name];
            if (typeof original !== "function") continue;

            const hadOwn = Object.hasOwn(app, name);
            const wrapped = function(...args) {
                const record = feature.#queues.get(this)?.[0];
                if (!record) return original.apply(this, args);
                const t0 = performance.now();
                record.started ??= t0;
                const finish = () => {
                    const end = performance.now();
                    addTime(record.phases, name, end - t0);
                    record.phaseIntervals.push([t0, end]);
                };
                let result;
                try {
                    result = original.apply(this, args);
                } catch (error) {
                    finish();
                    throw error;
                }
                if (result instanceof Promise) {
                    return result.finally(finish);
                }
                finish();
                return result;
            };

            app[name] = wrapped;
            patches.push({ name, wrapped, original, hadOwn });
        }
        this.#instancePatches.set(app, patches);
    }

    #unpatchInstance(app) {
        const patches = this.#instancePatches.get(app);
        if (!patches) return;
        this.#instancePatches.delete(app);

        for (const { name, wrapped, original, hadOwn } of patches) {
            if (app[name] !== wrapped) continue;
            if (hadOwn) app[name] = original;
            else delete app[name];
        }
    }

    /* ---------------------------------------------------- */
    /*  Обёртки                                             */
    /* ---------------------------------------------------- */

    #wrapRenderV2(original) {
        const feature = this;
        const { NONE } = foundry.applications.api.ApplicationV2.RENDER_STATES;

        return function(options = {}, _options = {}) {
            const force = typeof options === "boolean" ? options : Boolean(options?.force);
            const isFirst = this.state <= NONE;

            // Рендер без force у закрытого окна — no-op ядра, мерить нечего.
            if (isFirst && !force) return original.apply(this, arguments);
            if (!isFirst && !feature.config.includeUpdates) return original.apply(this, arguments);

            feature.#patchInstance(this, V2_PHASES);
            // Стрелка — чтобы arguments был от этой функции, а не от #track.
            return feature.#track(this, () => original.apply(this, arguments), { isFirst, force, version: 2 });
        };
    }

    #wrapRenderV1(original) {
        const feature = this;

        return function(force = false, options = {}) {
            const isFirst = !this.rendered;
            if (isFirst && !force) return original.apply(this, arguments);
            if (!isFirst && !feature.config.includeUpdates) return original.apply(this, arguments);

            feature.#patchInstance(this, V1_PHASES);
            return feature.#track(this, () => original.apply(this, arguments), { isFirst, force, version: 1 });
        };
    }

    /**
     * Повторяет Hooks.callAll ядра (client/helpers/hooks.mjs), но меряет каждый обработчик.
     * Подменяется только для хуков, вызванных во время замеряемого рендера.
     */
    #wrapCallAll(original) {
        const feature = this;

        return function(hook, ...args) {
            const record = feature.#recordForHook(args[0]);
            if (!record) return original.call(this, hook, ...args);

            if (CONFIG.debug.hooks) {
                console.log(`DEBUG | Calling ${hook} hook with args:`);
                console.log(args);
            }
            const entries = Hooks.events[hook];
            if (!entries) return;

            const t0 = performance.now();
            for (const entry of Array.from(entries)) {
                const start = performance.now();
                callHookEntry(entry, args);
                addHandler(record, hook, entry.fn, performance.now() - start);
            }
            addTime(record.hooks, hook, performance.now() - t0);
        };
    }

    #wrapEnrich(original) {
        const feature = this;

        return function(...args) {
            const records = [...feature.#inFlight];
            if (!records.length) return original.apply(this, args);

            const start = performance.now();
            return original.apply(this, args).finally(() => {
                const end = performance.now();
                for (const record of records) {
                    record.enrich.count++;
                    record.enrich.intervals.push([start, end]);
                }
            });
        };
    }

    /** Хуки рендера получают окно первым аргументом; прочие — приписываем, только если рендер один. */
    #recordForHook(firstArg) {
        if (!this.#inFlight.size) return null;
        const own = this.#queues.get(firstArg)?.[0];
        if (own) return own;
        return this.#inFlight.size === 1 ? [...this.#inFlight][0] : null;
    }

    /* ---------------------------------------------------- */
    /*  Замер                                               */
    /* ---------------------------------------------------- */

    /**
     * Замер регистрируется до вызова render(): ядро начинает рендер синхронно,
     * и _prepareContext стартует раньше, чем render() вернёт промис.
     */
    #track(app, run, { isFirst, force, version }) {
        const record = {
            id: this.#nextId++,
            app: describeApp(app),
            version,
            isFirst,
            force,
            called: performance.now(),
            started: null,
            rendered: null,
            settled: null,
            phases: {},
            phaseIntervals: [],
            hooks: {},
            handlers: new Map(),
            enrich: { count: 0, intervals: [] }
        };

        let queue = this.#queues.get(app);
        if (!queue) this.#queues.set(app, queue = []);
        queue.push(record);
        this.#inFlight.add(record);

        const finish = error => {
            record.rendered = performance.now();
            record.error = error ? String(error?.message ?? error) : null;
            queue.shift();
            if (!queue.length && this.#queues.get(app) === queue) this.#queues.delete(app);
            this.#inFlight.delete(record);
            this.#settle(record);
        };

        let promise;
        try {
            promise = run();
        } catch (error) {
            finish(error);
            throw error;
        }

        // V1 render() не ждёт _render, но _render возвращает промис — меряем его.
        Promise.resolve(promise).then(() => finish(), error => finish(error));
        return promise;
    }

    /** Дождаться отрисовки браузером и записей long-animation-frame, затем отчитаться. */
    #settle(record) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
            record.settled = performance.now();
            setTimeout(() => {
                if (!this.active) return;
                const summary = this.#summarize(record);
                this.records.push(summary);
                if (this.records.length > MAX_RECORDS) this.records.shift();
                if (summary.total >= this.config.threshold) printRecord(summary);
            }, SETTLE_DELAY);
        }));
    }

    #observeFrames() {
        const supported = PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame");
        if (!supported) {
            log.warn("Render profiler: Long Animation Frames API is not supported, paint timing will be approximate");
            return;
        }

        const observer = new PerformanceObserver(list => {
            this.#frames.push(...list.getEntries());
            if (this.#frames.length > MAX_FRAMES) this.#frames.splice(0, this.#frames.length - MAX_FRAMES);
        });
        observer.observe({ type: "long-animation-frame", buffered: false });
        this.onCleanup(() => observer.disconnect());
    }

    #summarize(record) {
        const begin = record.called;
        const end = record.settled;

        const frames = this.#frames.filter(f => (f.startTime < end) && (f.startTime + f.duration > begin));
        const scripts = new Map();
        let styleLayout = 0;
        let forcedLayout = 0;
        let blocking = 0;
        for (const frame of frames) {
            blocking += frame.blockingDuration ?? 0;
            if (frame.styleAndLayoutStart) styleLayout += frame.startTime + frame.duration - frame.styleAndLayoutStart;
            for (const script of frame.scripts ?? []) {
                forcedLayout += script.forcedStyleAndLayoutDuration ?? 0;
                const key = `${shortUrl(script.sourceURL)} ${script.sourceFunctionName || script.invoker || ""}`.trim();
                addTime(scripts, key, script.duration);
            }
        }

        const handlers = [...record.handlers.values()]
            .sort((a, b) => b.ms - a.ms)
            .slice(0, 15)
            .map(h => ({ hook: h.hook, handler: h.label, ms: round(h.ms), calls: h.calls }));

        return {
            id: record.id,
            app: record.app,
            version: record.version,
            isFirst: record.isFirst,
            force: record.force,
            error: record.error,
            total: round(end - begin),
            queued: round((record.started ?? record.rendered) - begin),
            render: round(record.rendered - begin),
            // Интервалы объединяются: вложенные фазы нельзя складывать друг с другом.
            outsidePhases: round(Math.max(0,
                record.rendered - (record.started ?? record.rendered) - unionLength(record.phaseIntervals))),
            // Историческое имя поля сохранено для экспорта; это интервал до второго rAF.
            paint: round(end - record.rendered),
            phases: mapRound(record.phases),
            hooks: mapRound(record.hooks),
            handlers,
            enrich: {
                count: record.enrich.count,
                wall: round(unionLength(record.enrich.intervals)),
                sum: round(record.enrich.intervals.reduce((sum, [a, b]) => sum + b - a, 0))
            },
            frames: {
                count: frames.length,
                duration: round(frames.reduce((sum, f) => sum + f.duration, 0)),
                blocking: round(blocking),
                styleLayout: round(styleLayout),
                forcedLayout: round(forcedLayout),
                scripts: [...scripts.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10)
                    .map(([script, ms]) => ({ script, ms: round(ms) }))
            }
        };
    }

    /* ---------------------------------------------------- */
    /*  API                                                 */
    /* ---------------------------------------------------- */

    /** Сводка по классам окон: сколько раз, среднее и максимум. */
    report() {
        const groups = new Map();
        for (const record of this.records) {
            const key = `${record.app.class}${record.isFirst ? " (open)" : " (update)"}`;
            let group = groups.get(key);
            if (!group) groups.set(key, group = { renders: 0, totalSum: 0, max: 0, renderSum: 0, paintSum: 0, enrichSum: 0 });
            group.renders++;
            group.totalSum += record.total;
            group.max = Math.max(group.max, record.total);
            group.renderSum += record.render;
            group.paintSum += record.paint;
            group.enrichSum += record.enrich.wall;
        }

        const table = {};
        for (const [key, g] of [...groups.entries()].sort((a, b) => b[1].totalSum - a[1].totalSum)) {
            table[key] = {
                renders: g.renders,
                avg: round(g.totalSum / g.renders),
                max: round(g.max),
                avgRender: round(g.renderSum / g.renders),
                avgPaint: round(g.paintSum / g.renders),
                avgEnrich: round(g.enrichSum / g.renders)
            };
        }
        console.table(table);
        return table;
    }

    /** Скопировать все замеры в буфер обмена (JSON). */
    async copy() {
        const json = JSON.stringify({
            foundry: game.version,
            system: `${game.system.id} ${game.system.version}`,
            modules: game.modules.filter(m => m.active).map(m => `${m.id} ${m.version}`),
            records: this.records
        }, null, 1);
        await game.clipboard.copyPlainText(json);
        ui.notifications.info(`Laziriti Optimization: ${this.records.length} замеров скопировано в буфер обмена`);
        return json;
    }

    clear() {
        this.records = [];
    }
}

/* ---------------------------------------------------- */
/*  Вспомогательные функции                             */
/* ---------------------------------------------------- */

/** Копия Hooks.#call ядра: once-хуки снимаются, ошибки не прерывают цепочку. */
function callHookEntry(entry, args) {
    const { hook, id, fn, once } = entry;
    if (once) Hooks.off(hook, id);
    try {
        return entry.fn(...args);
    } catch (err) {
        const msg = `Error thrown in hooked function '${fn?.name}' for hook '${hook}'`;
        console.warn(`${CONST.vtt} | ${msg}`);
        if (hook !== "error") Hooks.onError("Hooks.#call", err, { msg, hook, fn, log: "error" });
    }
}

function addTime(target, key, ms) {
    if (target instanceof Map) target.set(key, (target.get(key) ?? 0) + ms);
    else target[key] = (target[key] ?? 0) + ms;
}

function addHandler(record, hook, fn, ms) {
    const key = `${hook}|${fnLabel(fn)}`;
    let handler = record.handlers.get(key);
    if (!handler) record.handlers.set(key, handler = { hook, label: fnLabel(fn), ms: 0, calls: 0 });
    handler.ms += ms;
    handler.calls++;
}

/** Имя функции + начало исходника — по нему можно найти модуль поиском по файлам. */
const labelCache = new WeakMap();
function fnLabel(fn) {
    if (typeof fn !== "function") return String(fn);
    let label = labelCache.get(fn);
    if (!label) {
        const source = Function.prototype.toString.call(fn).replace(/\s+/g, " ").slice(0, 140);
        label = fn.name ? `${fn.name} :: ${source}` : source;
        labelCache.set(fn, label);
    }
    return label;
}

function describeApp(app) {
    let title = "";
    try {
        title = app.title ?? "";
    } catch {
        // Геттер title у некоторых окон падает до первого рендера.
    }
    return {
        class: app.constructor?.name ?? "?",
        id: app.id ?? app.appId ?? null,
        title,
        document: app.document?.uuid ?? app.object?.uuid ?? null
    };
}

function shortUrl(url) {
    if (!url) return "(inline)";
    const match = url.match(/\/((?:modules|systems)\/[^/]+)\/.*?([^/?#]+)(?:[?#].*)?$/);
    if (match) return `${match[1]}/…/${match[2]}`;
    return url.split(/[?#]/)[0].split("/").pop() || url;
}

function unionLength(intervals) {
    if (!intervals.length) return 0;
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [start, end] = sorted[0];
    for (const [a, b] of sorted.slice(1)) {
        if (a > end) {
            total += end - start;
            [start, end] = [a, b];
        } else end = Math.max(end, b);
    }
    return total + end - start;
}

function mapRound(object) {
    return Object.fromEntries(
        Object.entries(object).sort((a, b) => b[1] - a[1]).map(([key, ms]) => [key, round(ms)])
    );
}

function printRecord(r) {
    const label = r.app.title ? `${r.app.class} «${r.app.title}»` : r.app.class;
    console.groupCollapsed(
        `%cLazopt profiler%c ${label} — ${r.total} мс ${r.isFirst ? "(открытие)" : "(обновление)"}`
        + ` | рендер ${r.render} · до 2-го rAF ${r.paint} · enrich ${r.enrich.wall} (${r.enrich.count})`,
        "color: #fff; background: #7a3cff; padding: 1px 4px; border-radius: 3px",
        "color: inherit"
    );
    if (r.error) console.warn("Render error:", r.error);
    console.log("Фазы (мс, вложенные интервалы не складывать):", r.phases);
    console.log(`До начала фаз: ${r.queued} мс; вне измеренных фаз: ${r.outsidePhases} мс. `
        + "Интервал до второго rAF включает ожидание кадров и работу всей страницы, это не чистая отрисовка окна.");
    if (Object.keys(r.hooks).length) console.log("Хуки (мс):", r.hooks);
    if (r.handlers.length) console.table(r.handlers);
    if (r.frames.count) {
        console.log(
            `Long frames: ${r.frames.count}, ${r.frames.duration} мс; блокировка ${r.frames.blocking}; `
            + `стили/раскладка ${r.frames.styleLayout}; принудительная раскладка ${r.frames.forcedLayout}`
        );
        if (r.frames.scripts.length) console.table(r.frames.scripts);
    }
    console.groupEnd();
}
