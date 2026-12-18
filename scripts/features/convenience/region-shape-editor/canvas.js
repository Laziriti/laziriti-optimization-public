import { drawPoints, drawnPath, MAX_CURVE_SEGMENTS, pointsForPath } from "./geometry.js";
import { t, regionError } from "./text.js";

const MASK = 0xffcc33;
const HOLE = 0xff5577;

export function createOverlay() {
    const graphics = new PIXI.Graphics();
    graphics.eventMode = "none";
    canvas.stage.addChild(graphics);
    return graphics;
}

export function destroyOverlay(graphics) {
    if (!graphics || graphics.destroyed) return;
    graphics.removeFromParent();
    graphics.destroy();
}

function width() {
    return 2 / Math.max(0.01, canvas.stage.scale.x);
}

function paintPolygon(graphics, points, color, alpha) {
    if (points.length < 6) return;
    graphics.lineStyle(width(), color, 0.95);
    if (alpha) graphics.beginFill(color, alpha);
    graphics.drawPolygon(points);
    if (alpha) graphics.endFill();
}

export function paintPaths(graphics, paths, color = MASK, alpha = 0.13) {
    const pathData = paths.map(path => ({ path, hole: !ClipperLib.Clipper.Orientation(path) }));
    const hasHoles = pathData.some(data => data.hole);
    for (const { path, hole } of pathData) {
        paintPolygon(graphics, pointsForPath(path), hole ? HOLE : color, hasHoles ? 0 : alpha);
    }
}

export function drawOnCanvas(tool, tolerance, signal) {
    if (signal.aborted) return Promise.resolve(null);
    const view = canvas.app.view;
    if (!view) throw regionError("CanvasMissing");
    const graphics = createOverlay();
    const oldCursor = view.style.cursor;
    view.style.cursor = "crosshair";

    return new Promise((resolve, reject) => {
        const listeners = new AbortController();
        let start, current, pointerId;
        const vertices = [];

        const listen = (target, event, handler) => target.addEventListener(event, handler,
            { signal: listeners.signal, capture: true });
        const position = event => canvas.canvasCoordinatesFromClient({ x: event.clientX, y: event.clientY });
        const block = event => {
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        const redraw = () => {
            graphics.clear();
            const points = tool === "polygon"
                ? (current ? [...vertices, current] : vertices).flatMap(({ x, y }) => [x, y])
                : drawPoints(tool, start, current, tolerance);
            if (points.length >= 6) paintPolygon(graphics, points, MASK, 0.2);
            else if (points.length === 4) {
                graphics.lineStyle(width(), MASK).moveTo(points[0], points[1]).lineTo(points[2], points[3]);
            }
        };

        const finish = (points, error) => {
            listeners.abort();
            if (pointerId != null && view.hasPointerCapture(pointerId)) view.releasePointerCapture(pointerId);
            if (view.style.cursor === "crosshair") view.style.cursor = oldCursor;
            destroyOverlay(graphics);
            if (error) reject(error);
            else if (!points) resolve(null);
            else {
                try {
                    resolve(drawnPath(points, tool === "polygon"));
                } catch (failure) {
                    reject(failure);
                }
            }
        };
        const complete = () => {
            if (vertices.length < 3) return ui.notifications.warn(t("InvalidPolygon"));
            finish(vertices.flatMap(({ x, y }) => [x, y]));
        };
        const handle = callback => event => {
            try {
                callback(event);
            } catch (error) {
                finish(null, error);
            }
        };

        listen(window, "pointerdown", handle(event => {
            if (event.target !== view) return;
            block(event);
            if (event.button !== 0 || !event.isPrimary || start) return;
            if (tool === "polygon" && vertices.length >= MAX_CURVE_SEGMENTS) {
                return ui.notifications.warn(t("TooManyEdges", { max: MAX_CURVE_SEGMENTS }));
            }
            current = position(event);
            if (tool === "polygon") vertices.push(current);
            else {
                start = current;
                pointerId = event.pointerId;
                // Если браузер не захватил указатель, его движение и отпускание всё равно слушает window.
                try {
                    view.setPointerCapture(pointerId);
                } catch {}
            }
            redraw();
        }));
        listen(window, "pointermove", handle(event => {
            if (tool === "polygon" ? !event.isPrimary || !vertices.length : event.pointerId !== pointerId) return;
            if (tool !== "polygon" || event.target === view) block(event);
            current = position(event);
            redraw();
        }));
        listen(window, "pointerup", handle(event => {
            if (tool === "polygon" && event.target === view) block(event);
            if (event.pointerId !== pointerId) return;
            block(event);
            finish(drawPoints(tool, start, position(event), tolerance));
        }));
        listen(window, "contextmenu", handle(event => {
            if (event.target !== view) return;
            block(event);
            if (tool === "polygon") complete();
        }));
        listen(window, "pointercancel", event => {
            if (event.pointerId === pointerId || (tool === "polygon" && event.isPrimary)) finish();
        });
        listen(window, "keydown", handle(event => {
            if (event.key === "Escape") {
                block(event);
                finish();
            } else if (tool === "polygon" && event.key === "Enter") {
                block(event);
                if (!event.repeat) complete();
            } else if (tool === "polygon" && ["Backspace", "Delete"].includes(event.key)) {
                block(event);
                vertices.pop();
                redraw();
            }
        }));
        // В фазе захвата window также получает blur полей и кнопок при клике по холсту.
        listen(window, "blur", event => {
            if (event.target === window) finish();
        });
        listen(signal, "abort", () => finish());
        ui.notifications.info(t(tool === "polygon" ? "DrawPolygonHint" : tool === "circle" ? "DrawCircleHint" : "DrawDragHint"));
    });
}
