export const SPOTLIGHT_KEY = "LAZOPT.Features.gmSpotlight";
export const GRANTS_KEY = "gmSpotlight.grants";
export const ENABLED_KEY = "gmSpotlight.enabled";
export const SIGNAL = "lazopt.spotlight";
export const TTL = 1800;
export const HEARTBEAT = 400;
export const THROTTLE = 33;
export const DOUBLE_PRESS = 260;

/** Плавное догоняющее движение удалённого света, включая кратчайший поворот через 0°. */
export function smoothSignal(current, target, elapsed) {
    const alpha = 1 - Math.exp(-Math.min(100, Math.max(0, elapsed)) / 25);
    const angle = ((target.rotation - current.rotation + 540) % 360 + 360) % 360 - 180;
    const next = {
        ...target,
        x: current.x + (target.x - current.x) * alpha,
        y: current.y + (target.y - current.y) * alpha,
        rotation: current.rotation + angle * alpha
    };
    if (Math.hypot(next.x - target.x, next.y - target.y) < 0.5) {
        next.x = target.x;
        next.y = target.y;
    }
    if (Math.abs(angle * (1 - alpha)) < 0.5) next.rotation = target.rotation;
    return next;
}

// Радиусы в клетках: пресеты не зависят от единиц расстояния выбранной системы.
export const PRESETS = Object.freeze({
    flashlight: { bright: 3, dim: 6, angle: 60, color: "#e4efff", alpha: 0.15 },
    torch: { bright: 2, dim: 4, angle: 360, color: "#ffad55", alpha: 0.35, animation: "torch" },
    lighter: { bright: 0.3, dim: 1, angle: 360, color: "#ffc36b", alpha: 0.25, animation: "flame" },
    candle: { bright: 0.5, dim: 1.5, angle: 360, color: "#ffd69c", alpha: 0.25, animation: "torch" },
    lantern: { bright: 2, dim: 4, angle: 360, color: "#ffe0a0", alpha: 0.25 },
    magic: { bright: 2, dim: 3, angle: 360, color: "#a8bfff", alpha: 0.3, animation: "pulse" }
});

export function normalizeGrant(value) {
    if (!value || !Object.hasOwn(PRESETS, value.preset)) return null;
    return {
        preset: value.preset,
        scale: Math.min(5, Math.max(0.25, Number(value.scale) || 1)),
        audience: value.audience === "owner" ? "owner" : "all"
    };
}

/** Координаты и направление проверяются до создания геометрии или обращения к сцене. */
export function validSignal(data) {
    return data && typeof data.sceneId === "string" && typeof data.levelId === "string"
        && Number.isSafeInteger(data.seq) && data.seq > 0
        && typeof data.on === "boolean"
        && (data.pinned === undefined || typeof data.pinned === "boolean")
        && (!data.on || ([data.x, data.y, data.rotation].every(Number.isFinite)
            && Math.abs(data.x) <= 1e7 && Math.abs(data.y) <= 1e7));
}

export function lightData(grant, signal, gridSize, elevation) {
    const preset = PRESETS[grant.preset];
    const pixels = gridSize * grant.scale;
    return {
        x: signal.x, y: signal.y, level: signal.levelId, elevation,
        rotation: ((signal.rotation % 360) + 360) % 360,
        bright: preset.bright * pixels, dim: preset.dim * pixels,
        angle: preset.angle, color: preset.color, alpha: preset.alpha,
        animation: { type: preset.animation ?? null, speed: 4, intensity: 3 },
        walls: false, vision: true, preview: true, disabled: false
    };
}
