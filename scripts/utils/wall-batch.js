import { guardDocumentBatch } from "./document-batch.js";

export function snapshotWalls(scene) {
    return new Map(scene.walls.contents.map(wall => [wall.id, wall.toObject()]));
}

export function wallsUnchanged(scene, snapshot) {
    return scene.walls.size === snapshot.size && matchesWalls(scene, [...snapshot.values()]);
}

export function matchesWalls(scene, sources) {
    return sources.every(source => {
        const wall = scene.walls.get(source._id);
        return wall && foundry.utils.equals(wall.toObject(), source);
    });
}

export class WallPlanError extends Error {}

export function guardedWallOperation(scene, action, field, expected, checkCurrent) {
    return guardDocumentBatch({
        documentName: "Wall", parent: scene, isUndo: true, action,
        ...(action === "create" ? { keepId: true } : {})
    }, field, expected, checkCurrent, (actual, expected) => {
        const prepared = action === "create" ? actual.map(wall => wall.toObject?.() ?? wall) : actual;
        return foundry.utils.equals(prepared, expected);
    }, () => new WallPlanError("Rejected"));
}
