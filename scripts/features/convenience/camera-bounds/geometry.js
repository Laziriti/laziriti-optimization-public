const EPS = 1e-7;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Полуплоскости видимого прямоугольника текстуры, с учётом обрезки общим холстом. */
export function backgroundPlanes(mesh, rect) {
    if (!mesh?.visible || !mesh.texture?.valid) return null;
    const { width, height, x, y, rotation, anchor, scale } = mesh;
    if (![width, height, x, y, rotation, anchor?.x, anchor?.y, scale?.x, scale?.y,
        rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)
        || width <= 0 || height <= 0 || rect.width <= 0 || rect.height <= 0) return null;
    const c = Math.cos(rotation), s = Math.sin(rotation);
    const dx = (0.5 - anchor.x) * width * Math.sign(scale.x);
    const dy = (0.5 - anchor.y) * height * Math.sign(scale.y);
    const cx = x + c * dx - s * dy, cy = y + s * dx + c * dy;
    return [
        [c, s, c * cx + s * cy + width / 2],
        [-c, -s, -c * cx - s * cy + width / 2],
        [-s, c, -s * cx + c * cy + height / 2],
        [s, -c, s * cx - c * cy + height / 2],
        [1, 0, rect.x + rect.width], [-1, 0, -rect.x],
        [0, 1, rect.y + rect.height], [0, -1, -rect.y]
    ];
}

/** Допустимые центры камеры: от каждой границы отступаем на проекцию половины экрана. */
function centerPolygon(planes, width, height, scale, rect) {
    let polygon = [
        { x: rect.x, y: rect.y }, { x: rect.x + rect.width, y: rect.y },
        { x: rect.x + rect.width, y: rect.y + rect.height }, { x: rect.x, y: rect.y + rect.height }
    ];
    for (const [a, b, edge] of planes) {
        const limit = edge - (Math.abs(a) * width + Math.abs(b) * height) / (2 * scale);
        const next = [];
        for (let i = 0; i < polygon.length; i++) {
            const p = polygon[i], q = polygon[(i + 1) % polygon.length];
            const dp = a * p.x + b * p.y - limit, dq = a * q.x + b * q.y - limit;
            if (dp <= 0) next.push(p);
            if ((dp <= 0) !== (dq <= 0)) {
                const t = dp / (dp - dq);
                next.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
            }
        }
        polygon = next;
        if (!polygon.length) break;
    }
    return polygon;
}

/** Расчёт выполняется при смене геометрии/экрана, а не на каждом кадре панорамирования. */
export function createCameraConstraint(planes, rect, width, height) {
    if (!planes || ![width, height].every(n => Number.isFinite(n) && n > 0)) return null;
    let high = Math.max(width / rect.width, height / rect.height), low = 0;
    let polygon;
    // Фон может быть полностью за пределами холста: в этом случае ограничивать нечего.
    for (let i = 0; i < 32; i++, high *= 2) {
        polygon = centerPolygon(planes, width, height, high, rect);
        if (polygon.length) break;
    }
    if (!polygon?.length) return null;
    for (let i = 0; i < 40; i++) {
        const middle = (low + high) / 2;
        if (centerPolygon(planes, width, height, middle, rect).length) high = middle;
        else low = middle;
    }
    const minScale = high * (1 + EPS);
    return view => {
        // Заполнение экрана важнее штатного maxZoom (например, очень маленький фон).
        const scale = Math.max(view.scale, minScale);
        const centers = centerPolygon(planes, width, height, scale, rect);
        if (!centers.length) return view;
        if (planes.every(([a, b, edge]) => a * view.x + b * view.y
            + (Math.abs(a) * width + Math.abs(b) * height) / (2 * scale) <= edge + EPS)) {
            return { ...view, scale };
        }
        let best, distance = Infinity;
        for (let i = 0; i < centers.length; i++) {
            const p = centers[i], q = centers[(i + 1) % centers.length];
            const dx = q.x - p.x, dy = q.y - p.y;
            const t = clamp(((view.x - p.x) * dx + (view.y - p.y) * dy) / (dx * dx + dy * dy) || 0, 0, 1);
            const x = p.x + t * dx, y = p.y + t * dy;
            const d = (view.x - x) ** 2 + (view.y - y) ** 2;
            if (d < distance) { best = { x, y, scale }; distance = d; }
        }
        return best;
    };
}
