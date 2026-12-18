import { regionError } from "./text.js";

export const MAX_CURVE_SEGMENTS = 2048;
export const MAX_STRICT_EDGES = 2000;
const MAX_COORDINATE = 1e9;
const MAX_RESULT_SHAPES = 12000;

function clipper() {
    const library = globalThis.ClipperLib;
    if (!library?.Clipper || !library?.PolyTree) throw regionError("ClipperMissing");
    return library;
}

export function clipScale() {
    return CONST.CLIPPER_SCALING_FACTOR;
}

function treeFor(operation, subject, mask = []) {
    const { Clipper, PolyTree, PolyType, PolyFillType, ClipType } = clipper();
    const tree = new PolyTree();
    if ((!subject.length && operation !== "union" && operation !== "xor")
        || (!mask.length && operation === "intersection") || (!subject.length && !mask.length)) return tree;

    const types = {
        union: ClipType.ctUnion, intersection: ClipType.ctIntersection,
        difference: ClipType.ctDifference, xor: ClipType.ctXor
    };
    const engine = new Clipper();
    engine.StrictlySimple = true;
    if (subject.length) engine.AddPaths(subject, PolyType.ptSubject, true);
    if (mask.length) engine.AddPaths(mask, PolyType.ptClip, true);
    if (!engine.Execute(types[operation], tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero)) {
        throw regionError("ClipFailed");
    }
    return tree;
}

export function pathsFor(operation, subject, mask) {
    return clipper().Clipper.PolyTreeToPaths(treeFor(operation, subject, mask));
}

export function equivalent(a, b) {
    return !pathsFor("xor", a, b).length;
}

export function shapesFor(paths) {
    const shapes = [];
    const stack = treeFor("union", paths).Childs().slice().reverse();
    while (stack.length) {
        const node = stack.pop();
        const points = pointsForPath(node.Contour());
        shapes.push({ type: "polygon", hole: node.IsHole(), points });
        if (shapes.length > MAX_RESULT_SHAPES) throw regionError("TooManyShapes", { max: MAX_RESULT_SHAPES });
        // В v14 отверстие вычитает уже добавленные формы. Остров добавляем после его отверстия.
        for (const child of node.Childs().slice().reverse()) stack.push(child);
    }
    return shapes;
}

export function pointsForPath(path) {
    const scale = clipScale();
    return path.flatMap(({ X, Y }) => [X / scale, Y / scale]);
}

export function drawPoints(tool, start, end, tolerance) {
    if (tool === "circle") {
        const radius = Math.hypot(end.x - start.x, end.y - start.y);
        return ellipsePoints(start.x, start.y, radius, radius, tolerance);
    }
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const w = Math.abs(start.x - end.x);
    const h = Math.abs(start.y - end.y);
    if (tool === "rectangle") return [x, y, x + w, y, x + w, y + h, x, y + h];
    return ellipsePoints(x + w / 2, y + h / 2, w / 2, h / 2, tolerance);
}

function ellipsePoints(x, y, rx, ry, tolerance) {
    const radius = Math.max(rx, ry);
    const count = radius <= tolerance ? 32 : Math.min(MAX_CURVE_SEGMENTS,
        Math.max(32, Math.ceil(Math.PI / Math.acos(1 - tolerance / radius))));
    const points = [];
    for (let i = 0; i < count; i++) {
        const angle = i * 2 * Math.PI / count;
        points.push(x + rx * Math.cos(angle), y + ry * Math.sin(angle));
    }
    return points;
}

function samePoint(a, b) {
    return a.X === b.X && a.Y === b.Y;
}

function gridPath(points, strict = false) {
    const path = [];
    if (points.length % 2) throw regionError("InvalidPolygon");
    const scale = clipScale();
    for (let i = 0; i < points.length; i += 2) {
        const [x, y] = [points[i], points[i + 1]];
        const X = Math.round(x * scale);
        const Y = Math.round(y * scale);
        if (![X, Y].every(n => Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE)) {
            throw regionError("InvalidCoordinates");
        }
        if (strict && (X / scale !== x || Y / scale !== y)) throw regionError("GridRounding");
        const point = { X, Y };
        if (!path.length || !samePoint(path.at(-1), point)) path.push(point);
    }
    if (path.length > 1 && samePoint(path[0], path.at(-1))) path.pop();
    if (path.length < 3 || !clipper().Clipper.Area(path)) throw regionError("InvalidPolygon");
    return path;
}

export function drawnPath(points, validate = false) {
    const path = gridPath(points);
    if (validate) {
        if (path.length > MAX_CURVE_SEGMENTS) throw regionError("TooManyEdges", { max: MAX_CURVE_SEGMENTS });
        const edges = edgesFor(path, 0);
        for (let i = 0; i < edges.length; i++) {
            for (let j = i + 1; j < edges.length; j++) checkPair(edges[i], edges[j]);
        }
    }
    if (!clipper().Clipper.Orientation(path)) path.reverse();
    return path;
}

function strictPoints(shape) {
    if (shape.gridBased) throw regionError("StrictShape");
    if (shape.type === "polygon") return shape.points;
    if (shape.type !== "rectangle" || shape.rotation % 90) throw regionError("StrictShape");

    const { x, y, width, height, anchorX, anchorY, rotation } = shape;
    const quarter = ((rotation / 90) % 4 + 4) % 4;
    const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][quarter];
    const ux = cos * width, uy = sin * width;
    const vx = -sin * height, vy = cos * height;
    const ax = x - (anchorX * ux + anchorY * vx);
    const ay = y - (anchorX * uy + anchorY * vy);
    return [ax, ay, ax + ux, ay + uy, ax + ux + vx, ay + uy + vy, ax + vx, ay + vy];
}

function edgesFor(path, shape) {
    return path.map((a, i) => {
        const b = path[(i + 1) % path.length];
        return {
            i, shape, count: path.length,
            minX: Math.min(a.X, b.X), maxX: Math.max(a.X, b.X),
            minY: Math.min(a.Y, b.Y), maxY: Math.max(a.Y, b.Y),
            x: BigInt(a.X), y: BigInt(a.Y),
            dx: BigInt(b.X - a.X), dy: BigInt(b.Y - a.Y)
        };
    });
}

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

function checkPair(a, b) {
    if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY) return;
    const sameShape = a.shape === b.shape;
    const adjacent = sameShape && (b.i - a.i === 1 || b.i - a.i === a.count - 1);
    const x = b.x - a.x;
    const y = b.y - a.y;
    let denominator = cross(a.dx, a.dy, b.dx, b.dy);
    if (!denominator) {
        if (!sameShape || cross(x, y, a.dx, a.dy)) return;
        const overlap = Math.max(
            Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX),
            Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
        );
        if (!adjacent || overlap > 0) throw regionError("SelfIntersection");
        return;
    }

    let t = cross(x, y, b.dx, b.dy);
    let u = cross(x, y, a.dx, a.dy);
    if (denominator < 0n) {
        denominator = -denominator;
        t = -t;
        u = -u;
    }
    if (t < 0n || u < 0n || t > denominator || u > denominator) return;
    if (sameShape && !adjacent) throw regionError("SelfIntersection");
    if ((a.dx * t) % denominator || (a.dy * t) % denominator) throw regionError("IntersectionRounding");
}

export async function checkStrict(shapes, checkCurrent) {
    const edges = [];
    for (const [index, shape] of shapes.entries()) {
        const points = strictPoints(shape);
        if (edges.length + points.length / 2 > MAX_STRICT_EDGES) {
            throw regionError("TooManyEdges", { max: MAX_STRICT_EDGES });
        }
        edges.push(...edgesFor(gridPath(points, true), index));
    }
    for (let i = 0; i < edges.length; i++) {
        if (i % 48 === 0) {
            await new Promise(resolve => setTimeout(resolve, 0));
            checkCurrent();
        }
        for (let j = i + 1; j < edges.length; j++) checkPair(edges[i], edges[j]);
    }
}

export function vertexCount(shapes) {
    return shapes.reduce((sum, shape) => sum + (shape.type === "polygon" ? shape.points.length / 2 : 4), 0);
}
