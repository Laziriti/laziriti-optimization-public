import { checkStrict, equivalent, pathsFor, shapesFor, vertexCount } from "./geometry.js";
import { newRegionData, prepareShapes, readGeometry, snapshot } from "./documents.js";
import { regionError, t } from "./text.js";

export const OPERATIONS = {
    split: { label: "Split", detail: "SplitDetail", suffix: "SplitSuffix", clip: "intersection" },
    copy: { label: "Copy", detail: "CopyDetail", suffix: "CopySuffix", clip: "intersection" },
    cut: { label: "Cut", detail: "CutDetail", suffix: "CutSuffix", clip: "difference" },
    union: { label: "Union", detail: "UnionDetail", suffix: "UnionSuffix", clip: "union" }
};

export function calculatePlan(scene, config) {
    const { sourceId, maskIds, drawings, operation, output, name, deleteMasks } = config;
    const source = scene.regions.get(sourceId);
    if (!source) throw regionError("PickSource");
    const masks = maskIds.map(id => scene.regions.get(id));
    if (masks.some(region => !region)) throw regionError("MaskGone");
    if (!masks.length && !drawings.length) throw regionError("PickMask");
    const inputs = snapshot(scene, [sourceId, ...maskIds]);
    const a = readGeometry(source);
    const b = pathsFor("union", [...masks.flatMap(readGeometry), ...drawings]);
    if (!a.length) throw regionError("EmptySource");
    if (!b.length) throw regionError("EmptyMask");

    const definition = OPERATIONS[operation];
    const resultPaths = pathsFor(definition.clip, a, b);
    const intersection = definition.clip === "intersection";
    if (!resultPaths.length) throw regionError(intersection ? "NoOverlap" : "EmptyResult");
    if (!intersection && equivalent(a, resultPaths)) throw regionError("NoChange");
    const remainder = operation === "split" ? pathsFor("difference", a, b) : [];
    if (operation === "split" && !remainder.length) throw regionError("EmptyRemainder");

    const result = prepareShapes(source, resultPaths, shapesFor(resultPaths));
    const writesSource = operation === "split" || (!intersection && output === "modify");
    const createsRegion = intersection || output !== "modify";
    const removesSource = !intersection && output === "replace";
    const deletes = deleteMasks ? [...maskIds] : [];
    if (removesSource) deletes.unshift(sourceId);
    const created = createsRegion ? newRegionData(source, name || t(definition.suffix, { name: source.name }), result) : null;
    const updatedShapes = operation === "split" ? prepareShapes(source, remainder, shapesFor(remainder)) : result;

    return {
        label: t(definition.label), inputs, result, resultPaths, remainder,
        creates: created ? [created] : [],
        updates: writesSource ? [{ _id: sourceId, shapes: updatedShapes }] : [],
        deletes,
        geometryContext: gridContext(scene)
    };
}

export function gridContext(scene) {
    // Формы по сетке зависят от её размера, типа и единиц сцены.
    return JSON.stringify(scene.grid.toObject?.() ?? scene.grid);
}

export async function inspectRegions(scene, ids, checkCurrent, progress) {
    const changes = [];
    const skipped = [];
    const inputs = snapshot(scene, ids);
    for (const [index, id] of ids.entries()) {
        progress(index + 1, ids.length);
        await new Promise(resolve => setTimeout(resolve, 0));
        checkCurrent();
        const original = inputs.get(id);
        const region = scene.regions.get(id);
        try {
            if (!region || !original) throw regionError("MaskGone");
            const before = readGeometry(region);
            const oldShapes = original.shapes;
            if (!before.length) throw regionError("EmptySource");
            await checkStrict(oldShapes, checkCurrent);
            const next = shapesFor(before);
            const oldVertices = vertexCount(oldShapes);
            const newVertices = vertexCount(next);
            if (next.length > oldShapes.length || (next.length === oldShapes.length && newVertices >= oldVertices)) {
                throw regionError("NoSimplification");
            }
            await checkStrict(next, checkCurrent);
            const shapes = prepareShapes(region, before, next);
            changes.push({ _id: id, name: region.name, shapes, oldCount: oldShapes.length, oldVertices, newVertices });
        } catch (error) {
            checkCurrent();
            skipped.push({ name: original?.name ?? id, reason: error.message });
        }
    }
    return {
        changes, skipped, plan: {
            label: t("OptimizeLabel", { count: changes.length }),
            inputs: new Map(changes.map(change => [change._id, inputs.get(change._id)])),
            creates: [], updates: changes.map(({ _id, shapes }) => ({ _id, shapes })), deletes: []
        }
    };
}
