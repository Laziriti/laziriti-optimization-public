import { guardDocumentBatch } from "../../../utils/document-batch.js";
import { equivalent } from "./geometry.js";
import { regionError, t } from "./text.js";

export const HISTORY_LIMIT = 10;

function cleanData(data) {
    if (!data) return null;
    // Ограничения вычисляются из стен. Регионы с этой настройкой исключены из операций.
    const { _stats, _shapeConstraints, ...region } = data;
    if (region.behaviors) region.behaviors = region.behaviors.map(({ _stats, ...behavior }) => behavior);
    return region;
}

function dataFor(scene, id) {
    return cleanData(scene.regions.get(id)?.toObject());
}

const equals = (a, b) => foundry.utils.equals(a, b);

export function snapshot(scene, ids) {
    return new Map([...new Set(ids)].map(id => [id, dataFor(scene, id)]));
}

function assertSnapshot(scene, expected) {
    for (const [id, source] of expected) {
        if (!equals(dataFor(scene, id), source)) {
            throw regionError("Stale", { name: source?.name ?? id });
        }
    }
}

export function readGeometry(region) {
    const original = region.toObject();
    if (original.attachment?.token) throw regionError("Attached", { name: region.name });
    if (original.restriction?.enabled) throw regionError("Restricted", { name: region.name });
    return region.clipperPaths;
}

function normalize(scene, source) {
    const Region = CONFIG.Region.documentClass;
    return new Region(foundry.utils.deepClone(source), { parent: scene, strict: true, fallback: false });
}

export function prepareShapes(region, paths, shapes) {
    const model = normalize(region.parent, { ...region.toObject(), shapes, _shapeConstraints: null });
    if (!equivalent(paths, model.clipperPaths)) throw regionError("GeometryMismatch");
    return model.toObject().shapes;
}

export function newRegionData(region, name, shapes) {
    const source = cleanData(region.toObject());
    const randomID = foundry.utils.randomID;
    return cleanData(normalize(region.parent, {
        ...source, _id: randomID(), name, shapes, _shapeConstraints: null,
        behaviors: source.behaviors.map(behavior => ({ ...behavior, _id: randomID() }))
    }).toObject());
}

function buildBatch(scene, before, after, checkCurrent) {
    const creates = [];
    const updates = [];
    const deletes = [];
    for (const [id, next] of after) {
        const prior = before.get(id);
        if (equals(prior, next)) continue;
        if (!next) deletes.push(id);
        else if (!prior) creates.push(next);
        else updates.push({ _id: id, shapes: next.shapes });
    }
    const validate = () => {
        checkCurrent();
        assertSnapshot(scene, before);
    };
    const actions = [
        ["create", "data", creates, prepared => prepared.map(value => cleanData(value.toObject?.() ?? value))],
        ["update", "updates", updates, prepared => prepared.map(change => {
            // Region добавляет null для вычисляемых ограничений отключённой геометрии.
            const { _shapeConstraints, ...rest } = change;
            return _shapeConstraints === null ? rest : change;
        })],
        ["delete", "ids", deletes, prepared => prepared]
    ];
    return actions.filter(([, , values]) => values.length).map(([action, field, values, normalizePrepared]) =>
        guardDocumentBatch({
            documentName: "Region", parent: scene, action, isUndo: true,
            ...(action === "create" ? { keepId: true, keepEmbeddedIds: true } : {})
        }, field, values, validate, (prepared, expected) => equals(normalizePrepared(prepared), expected),
        () => regionError("Rejected")));
}

async function write(scene, before, after, checkCurrent) {
    const operations = buildBatch(scene, before, after, checkCurrent);
    if (operations.length) await foundry.documents.modifyBatch(operations);
    for (const [id, expected] of after) {
        if (!equals(dataFor(scene, id), expected)) throw regionError("WriteMismatch");
    }
}

export class RegionHistory {
    #records = [];

    latest(scene) {
        return this.#records.find(record => record.scene === scene.uuid);
    }

    async commit(scene, plan, checkCurrent) {
        checkCurrent();
        assertSnapshot(scene, plan.inputs);
        const ids = [...plan.creates.map(data => data._id), ...plan.updates.map(data => data._id), ...plan.deletes];
        if (new Set(ids).size !== ids.length) throw regionError("IdConflict");
        const before = snapshot(scene, ids);
        const after = new Map(before);
        for (const data of plan.creates) {
            if (before.get(data._id)) throw regionError("IdConflict");
            after.set(data._id, data);
        }
        for (const { _id, shapes } of plan.updates) {
            const original = before.get(_id);
            after.set(_id, { ...original, shapes });
        }
        for (const id of plan.deletes) after.set(id, null);

        const record = { scene: scene.uuid, label: plan.label, before, after, partial: false };
        this.#records.unshift(record);
        try {
            await write(scene, new Map([...plan.inputs, ...before]), after, checkCurrent);
        } catch (error) {
            const current = snapshot(scene, ids);
            if ([...current].every(([id, data]) => equals(data, before.get(id)))) {
                this.#remove(record);
                throw error;
            }
            record.partial = true;
            try {
                // Сверяем каждую запись с известными состояниями. Не затираем сторонние правки.
                const recoverable = this.#recoverable(scene, record);
                await write(scene, recoverable, before, () => {});
                this.#remove(record);
            } catch (rollbackError) {
                this.#trim();
                console.error(t("Name"), error, rollbackError, this.backup(record));
                throw regionError("RollbackFailed");
            }
            console.error(t("Name"), error);
            throw regionError("RolledBack");
        }
        this.#trim();
    }

    async undo(scene, record, checkCurrent) {
        checkCurrent();
        if (record !== this.latest(scene)) throw regionError("UndoChanged");
        const current = record.partial ? this.#recoverable(scene, record) : record.after;
        assertSnapshot(scene, current);
        try {
            await write(scene, current, record.before, checkCurrent);
            this.#remove(record);
        } catch (error) {
            record.partial ||= [...current].some(([id, data]) => !equals(dataFor(scene, id), data));
            console.error(t("Name"), error, this.backup(record));
            throw error;
        }
    }

    backup(record) {
        return {
            scene: record.scene, operation: record.label,
            before: Object.fromEntries(record.before), after: Object.fromEntries(record.after)
        };
    }

    #recoverable(scene, record) {
        const current = snapshot(scene, record.before.keys());
        for (const [id, data] of current) {
            if (!equals(data, record.before.get(id)) && !equals(data, record.after.get(id))) {
                throw regionError("Stale", { name: data?.name ?? record.before.get(id)?.name ?? id });
            }
        }
        return current;
    }

    #remove(record) {
        this.#records.splice(this.#records.indexOf(record), 1);
    }

    #trim() {
        this.#records.length = Math.min(this.#records.length, HISTORY_LIMIT);
    }
}
