const gridLabels = {
    GRIDLESS: "GridGridless", SQUARE: "GridSquare", HEXODDR: "GridHexOddR",
    HEXEVENR: "GridHexEvenR", HEXODDQ: "GridHexOddQ", HEXEVENQ: "GridHexEvenQ"
};

export function sceneFields(t) {
    const loc = key => game.i18n.localize(key);
    const toggle = [[true, t("On")], [false, t("Off")]];
    const select = (path, label, initial, choices = toggle) => ({ path, label: t(label), initial, choices });
    const number = (path, label, initial, min, max, step = "any") =>
        ({ path, label: t(label), initial, type: "number", min, max, step });
    const effects = (registry, none, prefix) => [
        [none, t("None")],
        ...Object.entries(registry).map(([id, effect]) => [id, loc(effect.label ?? prefix + id)])
    ];
    const groups = {
        Grid: [
            select("grid.type", "GridType", 1, Object.entries(CONST.GRID_TYPES)
                .map(([key, id]) => [id, loc("SCENE." + gridLabels[key])])),
            number("grid.size", "Size", 100, CONST.GRID_MIN_SIZE, undefined, 1),
            number("grid.distance", "Distance", 5, 0),
            number("padding", "Padding", 0.25, 0, 0.5, 0.05)
        ],
        Lighting: [
            number("environment.darknessLevel", "Darkness", 0, 0, 1, 0.01),
            select("environment.globalLight.enabled", "Light", true),
            number("environment.globalLight.darkness.max", "Threshold", 1, 0, 1, 0.01),
            select("tokenVision", "Vision", true),
            select("fog.mode", "Fog", 1, Object.entries(CONST.FOG_EXPLORATION_MODES)
                .map(([key, id]) => [id, loc("SCENE.FIELDS.fog.MODES." + key)]))
        ],
        Appearance: [
            { path: "backgroundColor", label: t("Color"), initial: "#999999", type: "color" },
            select("weather", "Weather", "", effects(CONFIG.weatherEffects, "", ""))
        ],
        Access: [
            select("navigation", "Navigation", true),
            select("ownership.default", "Permission", 2, ["NONE", "LIMITED", "OBSERVER", "OWNER"]
                .map(key => [CONST.DOCUMENT_OWNERSHIP_LEVELS[key], t(key)]))
        ],
        Transition: [
            select("transition.type", "Effect", null, effects(CONFIG.Canvas.sceneTransitions, null, "SCENE.Transition.Types.")),
            number("transition.duration", "Duration", 1500, 500, 10000, 100),
            select("transition.activeOnly", "ActiveOnly", false)
        ]
    };
    if (game.modules.get("calendaria")?.active) {
        groups.Calendaria = [
            select("flags.calendaria.weatherFxOverride", "Fx", "inherit",
                [["inherit", t("Default")], ["on", t("On")], ["off", t("Off")]]),
            select("flags.calendaria.weatherSoundDisabled", "Sound", false,
                [[false, t("On")], [true, t("Off")]]),
            select("flags.calendaria.darknessSync", "Sync", "default",
                [["default", t("Default")], ["enabled", t("On")], ["disabled", t("Off")]]),
            select("flags.calendaria.fxmasterTopDownOverride", "Direction", "default",
                [["default", t("Default")], ["topdown", t("Top")], ["sideview", t("Side")]])
        ];
    }
    return groups;
}

export function droppedScenes(data) {
    const [type, id, ...rest] = (typeof data.uuid === "string" ? data.uuid : "").split(".");
    if (!id || rest.length || type !== data.type) return [];
    if (type === "Scene") return [game.scenes.get(id)].filter(Boolean);
    if (type !== "Folder") return [];
    const folder = game.folders.get(id);
    if (folder?.type !== "Scene") return [];
    return [folder, ...folder.getSubfolders(true)].flatMap(f => f.contents);
}

export function planScene(scene, values) {
    const { backgroundColor, ...changes } = values;
    // Как в SceneConfig, передаём изменения уровней вместе с документом сцены.
    if (backgroundColor) {
        if (!scene.levels.size) throw new Error("Scene has no levels");
        changes.levels = scene.levels.map(level => ({ _id: level.id, background: { color: backgroundColor } }));
    }
    const resize = ("padding" in changes && changes.padding !== scene.padding)
        || ("grid.size" in changes && changes["grid.size"] !== scene.grid.size);
    const autoReposition = resize && scene.levels.some(l => l.background?.src || l.foreground?.src);
    return { changes, options: { autoReposition } };
}

export async function applyScenes(ids, values, signal, progress) {
    const failed = [];
    let done = 0;
    for (const id of ids) {
        if (signal.aborted) break;
        const scene = game.scenes.get(id);
        try {
            if (!scene) throw new Error("Scene no longer exists");
            const { changes, options } = planScene(scene, values);
            if (!await scene.update(changes, options)) {
                // Ядро возвращает пустой результат и при отмене, и при совпадении всех значений.
                const requested = planScene(scene, values).changes;
                const diff = scene.updateSource(requested, { dryRun: true, fallback: false });
                if (Object.keys(diff).length) throw new Error("Scene update cancelled");
            }
            done++;
        } catch (error) {
            failed.push(scene?.name ?? id);
            console.error("Laziriti Optimization | Bulk scene editor", id, error);
        }
        progress(done + failed.length);
    }
    return { done, failed };
}
