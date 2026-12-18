import { Feature } from "../../../core/feature.js";
import { defineSocketHandler, getSocket } from "../../../core/socket.js";

export const ASSIGN = "rollControlAssign";
export const USED = "rollControlUsed";

export function valid({ faces, value, count }) {
    return Number.isSafeInteger(faces) && faces >= 2 && Number.isSafeInteger(value)
        && value >= 1 && value <= faces && Number.isInteger(count) && count >= 1 && count <= 999;
}

// Сохраняем порядок результатов. Без модификаторов каждый кубик — одно применение:
// значение получают первые `count` кубиков. Возвращает число израсходованных применений.
// В группе с отбором одна грань задана (одно применение), остальные переводим
// в допустимый диапазон до штатного keep().
export function applyFace(term, value, count = 1) {
    const { results, modifiers, faces } = term;
    if (!modifiers.length) {
        const used = Math.min(count, results.length);
        for (let i = 0; i < used; i++) results[i].result = value;
        return used;
    }
    const low = /^kl/i.test(modifiers[0]);
    const start = low ? value : 1;
    const width = low ? faces - value + 1 : value;
    const chosen = Math.floor(Math.random() * results.length);
    for (const [index, die] of results.entries()) {
        die.result = index === chosen ? value : start + Math.floor((die.result - 1) / faces * width);
    }
    return 1;
}

// Внутренний приёмник работает только пока у игрока есть назначения.
class Receiver extends Feature {
    static id = "rollControlReceiver";
    pending = new Map();

    remove(entry) {
        this.pending.delete(entry.faces);
        if (!this.pending.size) this.disable();
    }

    onDisable() {
        this.pending.clear();
    }

    onEnable() {
        this.hook("userConnected", (user, connected) => {
            if (connected) return;
            for (const entry of this.pending.values()) if (entry.gm === user.id) this.remove(entry);
        });
        const disconnect = () => this.disable();
        game.socket.on("disconnect", disconnect);
        this.onCleanup(() => game.socket.off("disconnect", disconnect));

        const receiver = this;
        const groups = new WeakMap();
        this.patch(foundry.dice.terms.Die.prototype, "roll", original => async function(options = {}) {
            // Не применять новое назначение к уже начатой группе.
            if (!this.results.length) {
                const entry = receiver.pending.get(this.faces);
                const simple = !this.modifiers.length
                    || (this.modifiers.length === 1 && /^k[hl]?(?:[1-9]\d*)?$/i.test(this.modifiers[0]));
                if (entry && simple && this.minValue === 1 && !options.maximize && !options.minimize
                    && !CONFIG.Dice.fulfillment.methods[this.method]?.interactive) groups.set(this, entry);
            }
            const entry = groups.get(this);
            const roll = await original.call(this, options);
            if (!entry || this.results.length !== Math.abs(this.number)) return roll;
            groups.delete(this);
            // За время ожидания другой бросок мог забрать последнее применение.
            if (receiver.pending.get(this.faces) !== entry || !game.users.get(entry.gm)?.isGM) return roll;
            entry.count -= applyFace(this, entry.value, entry.count);
            if (entry.count === 0) receiver.remove(entry);
            getSocket().executeForUsers(USED, [entry.gm], entry.id, entry.count).catch(console.error);
            return roll;
        });
    }
}

const receiver = new Receiver();
defineSocketHandler(ASSIGN, function(data) {
    const gm = this.socketdata?.userId;
    // Мастер принимает назначения только от самого себя: чужой мастер не подменяет его броски.
    if (!game.users.get(gm)?.isGM || (game.user.isGM && gm !== game.user.id) || !data?.id || !valid(data)) return false;
    const previous = receiver.pending.get(data.faces);
    if (data.cancel) {
        if (previous?.gm === gm && previous.id === data.id) receiver.remove(previous);
        return true;
    }
    if (previous) return false;
    receiver.enable();
    receiver.pending.set(data.faces, { ...data, gm });
    return true;
});
