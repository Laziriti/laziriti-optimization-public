export const WALL_TYPES = ["normal", "invisible", "terrain", "ethereal", "door", "secret"];
export const ALL_LEVELS = "";
export const levelIds = wall => Array.from(wall.levels ?? []).sort();

export function wallType(wall) {
    const { WALL_DOOR_TYPES: door, WALL_MOVEMENT_TYPES: move, EDGE_SENSE_TYPES: sense } = CONST;
    if (wall.door === door.SECRET) return "secret";
    if (wall.door === door.DOOR) return "door";
    if (wall.move === move.NONE) return "ethereal";
    const senses = [wall.sight, wall.light, wall.sound];
    if (senses.every(value => value === sense.NONE)) return "invisible";
    if (senses.includes(sense.LIMITED)) return "terrain";
    return "normal";
}

const point = (x, y) => ({ x, y, key: `${x},${y}` });
const box = (a, b) => new PIXI.Rectangle(Math.min(a.x, b.x) - 0.5, Math.min(a.y, b.y) - 0.5,
    Math.abs(a.x - b.x) + 1, Math.abs(a.y - b.y) + 1);
const sameLevel = (a, b) => !a.length || !b.length || a.some(id => b.includes(id));

function protectedWall(wall) {
    const { WALL_DOOR_TYPES: door, EDGE_DIRECTIONS: dir, EDGE_SENSE_TYPES: sense } = CONST;
    return wall.door !== door.NONE || wall.dir !== dir.BOTH || wall.animation != null
        || Object.keys(wall.flags ?? {}).length > 0
        || [wall.sight, wall.light, wall.sound].some(value => value === sense.PROXIMITY || value === sense.DISTANCE);
}

function distanceSquared(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const x = p.x - a.x;
    const y = p.y - a.y;
    const projection = x * dx + y * dy;
    if (projection <= 0) return x * x + y * y;
    if (projection >= length) return (p.x - b.x) ** 2 + (p.y - b.y) ** 2;
    return (x * dy - y * dx) ** 2 / length;
}

function simplify(points, epsilon) {
    const end = points.length - 1;
    const anchors = [0, end];
    if (points[0].key === points[end].key) {
        // Кольцу нужны минимум три неколлинеарные вершины.
        let opposite = 0;
        let farthest = 0;
        for (let i = 1; i < end; i++) {
            if (distanceSquared(points[i], points[0], points[0]) > distanceSquared(points[opposite], points[0], points[0])) {
                opposite = i;
            }
        }
        const fromAxis = p => Math.abs(foundry.utils.orient2dFast(points[0], points[opposite], p));
        for (let i = 1; i < end; i++) {
            if (fromAxis(points[i]) > fromAxis(points[farthest])) farthest = i;
        }
        if (!farthest) return [];
        anchors.splice(1, 0, Math.min(opposite, farthest), Math.max(opposite, farthest));
    }
    const keep = new Set(anchors);
    const pending = anchors.slice(1).map((last, i) => [anchors[i], last]);
    while (pending.length) {
        const [first, last] = pending.pop();
        let farthest = first;
        let max = epsilon ** 2;
        for (let i = first + 1; i < last; i++) {
            const distance = distanceSquared(points[i], points[first], points[last]);
            if (distance > max) {
                max = distance;
                farthest = i;
            }
        }
        if (farthest === first) continue;
        keep.add(farthest);
        pending.push([first, farthest], [farthest, last]);
    }
    return [...keep].sort((a, b) => a - b);
}

function intersects(a, b, { a: c, b: d }) {
    const { lineSegmentIntersects, orient2dFast } = foundry.utils;
    const shared = [a, b].find(p => p.key === c.key || p.key === d.key);
    const collinear = orient2dFast(a, b, c) === 0 && orient2dFast(a, b, d) === 0;
    if (!collinear) return !shared && lineSegmentIntersects(a, b, c, d);

    // Общий конец допустим. Наложение и касание середины сохраняем.
    const axis = a.x !== b.x ? "x" : "y";
    const start = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
    const end = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]));
    return shared ? start < end : start <= end;
}

function* chains(segments, incident) {
    const visited = new Set();
    function neighbor(segment, endpoint) {
        const touching = incident.get(endpoint.key).filter(other => sameLevel(segment.levels, other.levels));
        if (touching.length !== 2) return null;
        const next = touching.find(other => other !== segment);
        return next?.group === segment.group ? next : null;
    }

    function walk(segment, start) {
        const points = [start];
        const edges = [];
        let edge = segment;
        while (edge && !visited.has(edge)) {
            const last = points.at(-1);
            const next = last.key === edge.a.key ? edge.b : edge.a;
            points.push(next);
            edges.push(edge);
            visited.add(edge);
            edge = neighbor(edge, next);
        }
        return { points, edges };
    }

    for (const closed of [false, true]) {
        for (const segment of segments) {
            if (!segment.group || visited.has(segment)) continue;
            const start = closed ? segment.a : [segment.a, segment.b].find(p => !neighbor(segment, p));
            if (!start) continue;
            const chain = walk(segment, start);
            const { points, edges } = chain;
            if (edges.length < 2) continue;
            const unique = points[0].key === points.at(-1).key ? points.slice(0, -1) : points;
            if (new Set(unique.map(p => p.key)).size === unique.length) yield chain;
        }
    }
}

export function createWallPlan(snapshot, { epsilon, types, levels }) {
    const incident = new Map();
    const segments = [];
    let bounds;
    let selected = 0;
    let protectedCount = 0;
    for (const [id, wall] of snapshot) {
        const { _id, c, ...properties } = wall;
        const levelsOfWall = levelIds(wall);
        const targeted = types.has(wallType(wall))
            && (levelsOfWall.length ? levelsOfWall.every(level => levels.has(level)) : levels.has(ALL_LEVELS));
        if (targeted) selected++;
        const valid = c?.length === 4 && c.every(Number.isSafeInteger);
        if (!valid) {
            if (targeted) protectedCount++;
            continue;
        }
        const a = point(c[0], c[1]);
        const b = point(c[2], c[3]);
        const skip = a.key === b.key || protectedWall(wall);
        if (targeted && skip) protectedCount++;
        const group = targeted && !skip ? JSON.stringify({ ...properties, levels: levelsOfWall }) : null;
        const segment = { id, a, b, levels: levelsOfWall, group };
        segments.push(segment);
        for (const p of new Set([a.key, b.key])) {
            if (!incident.has(p)) incident.set(p, []);
            incident.get(p).push(segment);
        }
        const rect = box(a, b);
        if (bounds) bounds.enlarge(rect);
        else bounds = rect;
    }

    const updates = [];
    const ids = [];
    if (bounds && selected > protectedCount) {
        const index = new foundry.canvas.geometry.Quadtree(bounds, { maxDepth: 8 });
        const insert = segment => index.insert({ r: box(segment.a, segment.b), t: segment });
        for (const segment of segments) insert(segment);
        for (const { points, edges } of chains(segments, incident)) {
            const keep = simplify(points, epsilon);
            for (let i = 1; i < keep.length; i++) {
                const first = keep[i - 1];
                const last = keep[i];
                if (last - first < 2) continue;
                const a = points[first];
                const b = points[last];
                const replaced = new Set(edges.slice(first, last));
                const levels = edges[first].levels;
                const neighbors = (a, b) => [...index.getObjects(box(a, b))].filter(other => sameLevel(levels, other.levels));
                const originalCrossing = [...replaced].some(edge => neighbors(edge.a, edge.b)
                    .some(other => other !== edge && intersects(edge.a, edge.b, other)));
                if (originalCrossing || neighbors(a, b).some(other => !replaced.has(other) && intersects(a, b, other))) continue;
                updates.push({ _id: edges[first].id, c: [a.x, a.y, b.x, b.y] });
                for (const edge of edges.slice(first + 1, last)) ids.push(edge.id);
                insert({ a, b, levels });
            }
        }
    }
    return { updates, ids, selected, protectedCount, total: snapshot.size };
}
