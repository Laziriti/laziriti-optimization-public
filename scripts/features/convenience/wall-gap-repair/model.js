import { levelIds } from "../../optimization/wall-optimizer/model.js";

const distanceSquared = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const samePoint = (a, b) => a.x === b.x && a.y === b.y;
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const within = (value, a, b) => value >= Math.min(a, b) && value <= Math.max(a, b);
const onSegment = (p, a, b) => !cross(a, b, p) && within(p.x, a.x, b.x) && within(p.y, a.y, b.y);
const shareLevel = (a, b) => !a.length || !b.length || a.some(level => b.includes(level));
const boundsOf = (a, b, margin = 0.5) => new PIXI.Rectangle(
    Math.min(a.x, b.x) - margin, Math.min(a.y, b.y) - margin,
    Math.abs(a.x - b.x) + 2 * margin, Math.abs(a.y - b.y) + 2 * margin
);

function contact([a, b], [c, d]) {
    const abC = cross(a, b, c);
    const abD = cross(a, b, d);
    const cdA = cross(c, d, a);
    const cdB = cross(c, d, b);
    if (abC * abD < 0 && cdA * cdB < 0) return { crossing: true };
    const touches = [a, b, c, d].filter(point => onSegment(point, a, b) && onSegment(point, c, d));
    if (!touches.length) return null;
    if (touches.some(point => !samePoint(point, touches[0]))) return { crossing: true };
    return { point: touches[0] };
}

// Проверяем весь стык перед перемещением хотя бы одного его конца.
function moveJoint(nodes, target, index) {
    const changed = new Map();
    for (const { wall, end } of nodes) {
        if (samePoint(wall.points[end], target)) continue;
        const points = changed.get(wall) ?? [...wall.points];
        points[end] = target;
        changed.set(wall, points);
    }
    for (const [wall, [a, b]] of changed) {
        const [start, end] = wall.original;
        if ((b.x - a.x) * (end.x - start.x) + (b.y - a.y) * (end.y - start.y) <= 0) return false;
        const area = boundsOf(a, b);
        area.enlarge(boundsOf(...wall.points));
        for (const other of index.getObjects(area)) {
            if (other === wall || !shareLevel(wall.levels, other.levels)) continue;
            const before = contact(wall.points, other.points);
            const after = contact([a, b], changed.get(other) ?? other.points);
            if (before?.crossing || after?.crossing || (before && !after)) return false;
            if (!before && after && !samePoint(after.point, target)) return false;
        }
    }
    for (const [wall, points] of changed) wall.points = points;
    return changed.size > 0;
}

function repairEndpoints(segments, radius, index) {
    const cells = new Map();
    const cellKey = (levels, x, y) => `${levels}:${x},${y}`;
    for (const wall of segments) {
        for (const [end, point] of wall.original.entries()) {
            const x = Math.floor(point.x / radius);
            const y = Math.floor(point.y / radius);
            const key = cellKey(wall.levelKey, x, y);
            if (!cells.has(key)) cells.set(key, []);
            cells.get(key).push({ wall, end, point, x, y });
        }
    }

    let fixed = 0;
    const visited = new Set();
    for (const cell of cells.values()) {
        for (const start of cell) {
            if (visited.has(start)) continue;
            const nodes = [start];
            visited.add(start);
            for (const { wall, point, x, y } of nodes) {
                for (let dx = -1; dx <= 1; dx++) {
                    for (let dy = -1; dy <= 1; dy++) {
                        for (const node of cells.get(cellKey(wall.levelKey, x + dx, y + dy)) ?? []) {
                            if (node.wall === wall || visited.has(node) || distanceSquared(point, node.point) > radius ** 2) continue;
                            nodes.push(node);
                            visited.add(node);
                        }
                    }
                }
            }
            if (nodes.length < 2 || new Set(nodes.map(node => node.wall)).size !== nodes.length) continue;
            const positions = new Map();
            let minX = start.point.x, maxX = minX, minY = start.point.y, maxY = minY;
            for (const { wall, point } of nodes) {
                const key = `${point.x},${point.y}`;
                const prior = positions.get(key);
                positions.set(key, { point, fixed: Boolean(prior) || wall.fixed });
                minX = Math.min(minX, point.x);
                maxX = Math.max(maxX, point.x);
                minY = Math.min(minY, point.y);
                maxY = Math.max(maxY, point.y);
            }
            if (positions.size < 2 || (maxX - minX) ** 2 + (maxY - minY) ** 2 > radius ** 2) continue;
            const anchors = [...positions.values()].filter(position => position.fixed);
            if (anchors.length > 1) continue;
            const target = anchors[0]?.point ?? { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) };
            if (moveJoint(nodes, target, index)) fixed++;
        }
    }
    return fixed;
}

function gcd(a, b) {
    a = Math.abs(a);
    b = Math.abs(b);
    while (b) [a, b] = [b, a % b];
    return a;
}

function repairTees(segments, radius, index) {
    let fixed = 0;
    for (const wall of segments) {
        if (wall.fixed) continue;
        for (let end = 0; end < 2; end++) {
            const point = wall.points[end];
            let nearest;
            let ambiguous = false;
            for (const other of index.getObjects(boundsOf(point, point, radius + 0.5))) {
                if (other === wall || !shareLevel(wall.levels, other.levels)) continue;
                const [a, b] = other.points;
                if (onSegment(point, a, b)) {
                    nearest = null;
                    break;
                }
                if (wall.levelKey !== other.levelKey) continue;
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy);
                if (t <= 0 || t >= 1) continue;
                // Целочисленные точки диагонали идут с шагом (dx / НОД, dy / НОД).
                const steps = gcd(dx, dy);
                const step = Math.round(t * steps);
                if (!step || step === steps) continue;
                const target = { x: a.x + step * (dx / steps), y: a.y + step * (dy / steps) };
                const distance = distanceSquared(point, target);
                if (distance > radius ** 2) continue;
                if (!nearest || distance < nearest.distance) {
                    nearest = { target, distance };
                    ambiguous = false;
                } else if (distance === nearest.distance && !samePoint(target, nearest.target)) {
                    ambiguous = true;
                }
            }
            if (nearest && !ambiguous && moveJoint([{ wall, end }], nearest.target, index)) fixed++;
        }
    }
    return fixed;
}

export function planWallGapRepair(snapshot, { endpointRadius, teeRadius }) {
    const segments = [];
    let bounds;
    const margin = Math.max(endpointRadius, teeRadius) + 0.5;
    for (const [id, wall] of snapshot) {
        const c = wall.c;
        if (c?.length !== 4 || !c.every(Number.isSafeInteger)) continue;
        const points = [{ x: c[0], y: c[1] }, { x: c[2], y: c[3] }];
        if (samePoint(...points)) continue;
        const rect = boundsOf(...points, margin);
        const levels = levelIds(wall);
        segments.push({ id, points, original: points, rect, levels, levelKey: JSON.stringify(levels),
            fixed: Boolean(wall.door) || Object.keys(wall.flags ?? {}).length > 0 });
        if (bounds) bounds.enlarge(rect);
        else bounds = rect.clone();
    }
    if (!bounds) return { updates: [], endpoints: 0, tees: 0 };
    // Исходные области расширены на допуск и покрывают все допустимые перемещения.
    const index = new foundry.canvas.geometry.Quadtree(bounds, { maxDepth: 8 });
    for (const wall of segments) index.insert({ r: wall.rect, t: wall });
    const endpoints = endpointRadius ? repairEndpoints(segments, endpointRadius, index) : 0;
    const tees = teeRadius ? repairTees(segments, teeRadius, index) : 0;
    const updates = segments.filter(wall => wall.points !== wall.original)
        .map(({ id, points: [a, b] }) => ({ _id: id, c: [a.x, a.y, b.x, b.y] }));
    return { updates, endpoints, tees };
}
