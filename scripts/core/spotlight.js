import { MODULE_ID } from "../constants.js";
import { Feature } from "./feature.js";
import { log } from "./logger.js";
import { defineSocketHandler, getSocket } from "./socket.js";
import {
    ENABLED_KEY, GRANTS_KEY, SIGNAL, TTL, HEARTBEAT, THROTTLE, DOUBLE_PRESS,
    normalizeGrant, validSignal, lightData, smoothSignal
} from "../features/convenience/gm-spotlight/model.js";

export function spotlightGrants() {
    return game.settings.get(MODULE_ID, GRANTS_KEY) ?? {};
}

/** Назначения принадлежат миру и меняются только ГМом, а не приходят в пакете от владельца указки. */
export function registerSpotlightSettings() {
    game.settings.register(MODULE_ID, GRANTS_KEY, {
        scope: "world", config: false, type: new foundry.data.fields.ObjectField(), default: {},
        onChange: () => {
            syncSpotlight();
            spotlight.permissionsChanged();
        }
    });
    Hooks.on("updateSetting", setting => {
        if (setting.key === `${MODULE_ID}.${ENABLED_KEY}`) syncSpotlight();
    });
}

export function syncSpotlight() {
    if (!game.ready) return;
    if (game.settings.get(MODULE_ID, ENABLED_KEY)) spotlight.enable({});
    else spotlight.disable();
}

/** Свет за курсором с локальным переключением и закреплением, доступный по назначению ГМа. */
class SpotlightRuntime extends Feature {
    static id = "spotlightRuntime";
    #sources = new Map();
    #sequences = new Map();
    #focused = true;
    #interval = 0;
    #lit = false;
    #lastScene = null;
    #lastLevel = null;
    #lastPoint = null;
    #rotation = 0;
    #seq = Date.now() * 1000;
    #sentAt = 0;
    #lastSent = "";
    #lastLocal = "";
    #ownGrant = "";
    #ticker = null;
    #mode = "follow";
    #pinned = null;
    #keyTimer = 0;

    onEnable() {
        this.#ownGrant = JSON.stringify(normalizeGrant(spotlightGrants()[game.user.id]));
        this.#focused = document.hasFocus();
        this.listen(window, "blur", () => { this.#focused = false; if (this.#mode !== "pinned") this.#hide(); });
        this.listen(window, "focus", () => { this.#focused = true; this.#tick(); });
        this.listen(document, "visibilitychange", () => this.#tick());
        this.hook("canvasTearDown", () => {
            this.#cancelPress();
            this.#hide();
            this.#clear();
            this.#detachTicker();
            this.#pinned = null;
            if (this.#mode === "pinned") this.#mode = "follow";
        });
        this.hook("canvasReady", () => { this.#clear(); this.#lastPoint = null; this.#attachTicker(); this.#tick(); });
        this.hook("updateUser", (user, changes) => {
            if (changes.active === false || "viewedScene" in changes) this.#remove(user.id);
        });
        this.hook("userConnected", (user, connected) => { if (!connected) this.#remove(user.id); });
        // Без токенов v14 возвращает false до проверки источников света с vision:true.
        // Дополняем только этот случай, сохраняя штатные проверки невидимости и высоты.
        const runtime = this;
        this.patch(foundry.canvas.groups.CanvasVisibility.prototype, "testVisibility", original => function(points, options = {}) {
            const visible = original.call(this, points, options);
            if (visible || game.user.isGM || !runtime.#sources.size
                || canvas.effects.visionSources.some(source => source.active)) return visible;
            const config = this._createVisibilityTestConfig(Array.isArray(points) ? points : [points], options);
            return [...runtime.#sources.values()].some(({ source }) => source.active && source.testVisibility(config));
        });
        this.onCleanup(() => {
            this.#stopSender();
            this.#clear();
            this.#sequences.clear();
            this.#detachTicker();
            this.#cancelPress();
            this.#mode = "follow";
            this.#pinned = null;
        });
        this.#attachTicker();
        this.#syncSender();
    }

    /** Одиночное нажатие откладывается, чтобы двойное не гасило свет первым нажатием. */
    press() {
        if (!this.active || !canvas.ready || game.keyboard.hasFocus
            || !normalizeGrant(spotlightGrants()[game.user.id])) return false;
        if (this.#keyTimer) {
            this.#cancelPress();
            if (this.#mode === "pinned") {
                this.#mode = "follow";
                this.#pinned = null;
            } else {
                const source = this.#sources.get(game.user.id)?.source.data;
                const point = source ?? canvas.mousePosition;
                if (!point || !canvas.dimensions.sceneRect.contains(point.x, point.y)) return true;
                this.#pinned = { x: point.x, y: point.y, rotation: source?.rotation ?? this.#rotation };
                this.#mode = "pinned";
            }
            this.#lastLocal = this.#lastSent = "";
            this.#sentAt = -Infinity;
            this.#tick();
        } else {
            this.#keyTimer = setTimeout(() => {
                this.#keyTimer = 0;
                this.#mode = this.#mode === "off" ? "follow" : "off";
                this.#pinned = null;
                if (this.#mode === "off") this.#hide();
                else this.#tick();
            }, DOUBLE_PRESS);
        }
        return true;
    }

    #cancelPress() {
        clearTimeout(this.#keyTimer);
        this.#keyTimer = 0;
    }

    #attachTicker() {
        const ticker = canvas.app?.ticker;
        if (!ticker || this.#ticker === ticker) return;
        this.#detachTicker();
        this.#ticker = ticker;
        // До штатного PERCEPTION: новая геометрия и видимость попадут в тот же кадр.
        ticker.add(this.#frame, this, PIXI.UPDATE_PRIORITY.NORMAL + 4);
    }

    #detachTicker() {
        this.#ticker?.remove(this.#frame, this);
        this.#ticker = null;
    }

    #frame = () => {
        this.#tick();
        const elapsed = this.#ticker?.elapsedMS ?? 16.67;
        for (const [userId, record] of this.#sources) {
            if (userId === game.user.id || record.target.pinned) continue;
            record.current = smoothSignal(record.current, record.target, elapsed);
            this.#renderSource(userId, record);
        }
    };

    permissionsChanged() {
        const grants = spotlightGrants();
        const own = JSON.stringify(normalizeGrant(grants[game.user.id]));
        if (own !== this.#ownGrant) {
            this.#cancelPress();
            this.#hide();
            if (!normalizeGrant(grants[game.user.id]) || this.#ownGrant === "null") {
                this.#mode = "follow";
                this.#pinned = null;
            }
        }
        this.#ownGrant = own;
        for (const [userId, record] of this.#sources) {
            if (JSON.stringify(normalizeGrant(grants[userId])) !== record.grantSignature) this.#remove(userId);
        }
        if (this.active) this.#syncSender();
    }

    #syncSender() {
        if (!normalizeGrant(spotlightGrants()[game.user.id])) return this.#stopSender();
        // Heartbeat остаётся и в фоне; движение обновляет PIXI-тикер каждый кадр.
        if (!this.#interval) this.#interval = setInterval(() => this.#tick(), HEARTBEAT);
        this.#tick();
    }

    #stopSender() {
        clearInterval(this.#interval);
        this.#interval = 0;
        this.#hide();
    }

    #hide() {
        if (this.#lit) this.#publish(false);
        this.#lastPoint = null;
        this.#lastSent = "";
        this.#lastLocal = "";
    }

    #tick() {
        if (!this.active || !this.#interval) return;
        if (!normalizeGrant(spotlightGrants()[game.user.id])) return this.#stopSender();
        if (!canvas.ready || this.#mode === "off") return this.#hide();
        if (this.#mode !== "pinned" && (!this.#focused || document.hidden)) return this.#hide();
        // Foundry уже хранит координаты курсора в пространстве сцены; поля ввода и окна не выключают свет.
        const point = this.#pinned ?? canvas.mousePosition;
        if (!point || !canvas.dimensions.sceneRect.contains(point.x, point.y)) {
            return this.#hide();
        }
        if (this.#pinned) this.#rotation = this.#pinned.rotation;
        else if (this.#lastPoint) {
            const dx = point.x - this.#lastPoint.x;
            const dy = point.y - this.#lastPoint.y;
            if (Math.hypot(dx, dy) >= 2) this.#rotation = Math.atan2(dy, dx) * 180 / Math.PI - 90;
        }
        this.#lastPoint = { x: point.x, y: point.y };
        const signature = `${canvas.scene.id}:${canvas.level.id}:${Math.round(point.x)}:${Math.round(point.y)}:${Math.round(this.#rotation)}:${this.#mode}`;
        if (signature === this.#lastLocal && signature === this.#lastSent && performance.now() - this.#sentAt < HEARTBEAT) return;
        this.#publish(true, point, signature);
    }

    #publish(on, point, signature = "") {
        const wasLit = this.#lit;
        const data = {
            on, seq: ++this.#seq,
            pinned: this.#mode === "pinned",
            sceneId: on ? canvas.scene.id : this.#lastScene,
            levelId: on ? canvas.level.id : this.#lastLevel,
            ...(on ? { x: Math.round(point.x), y: Math.round(point.y), rotation: this.#rotation } : {})
        };
        this.#lit = on;
        this.#lastScene = data.sceneId;
        this.#lastLevel = data.levelId;
        // Локальный свет работает сразу и не зависит от готовности или задержки socketlib.
        this.receive(game.user.id, data);
        this.#lastLocal = signature;
        if (!on) this.#remove(game.user.id);
        const now = performance.now();
        if (on && wasLit && now - this.#sentAt < THROTTLE) return;
        this.#sentAt = now;
        this.#lastSent = signature;
        const socket = getSocket();
        if (socket) void socket.executeForOthers(SIGNAL, data).catch(error => log.warn("spotlight: send failed", error));
    }

    receive(userId, data) {
        if (!this.active || !game.settings.get(MODULE_ID, ENABLED_KEY) || !userId || !validSignal(data)) return;
        const user = game.users.get(userId);
        const grant = normalizeGrant(spotlightGrants()[userId]);
        if (!user?.active || !grant || data.seq <= (this.#sequences.get(userId) ?? 0)) return;
        this.#sequences.set(userId, data.seq);
        if (!data.on || !canvas.ready || data.sceneId !== canvas.scene.id || data.levelId !== canvas.level.id
            || (grant.audience === "owner" && game.user.id !== userId && !game.user.isGM)) {
            this.#remove(userId);
            return;
        }
        if (!canvas.dimensions.sceneRect.contains(data.x, data.y)) return;
        const signature = JSON.stringify([data.x, data.y, data.rotation, grant, data.levelId, Boolean(data.pinned)]);
        let record = this.#sources.get(userId);
        if (!record) {
            record = { source: new CONFIG.Canvas.lightSourceClass({ sourceId: `${MODULE_ID}.spotlight.${userId}` }), grant, current: data };
            this.#sources.set(userId, record);
        }
        clearTimeout(record.timer);
        // Закреплённый свет живёт до явного снятия, отзыва прав или отключения владельца.
        // Он не должен гаснуть из-за ограничения фоновых таймеров браузером.
        record.timer = userId !== game.user.id && !data.pinned ? setTimeout(() => this.#remove(userId), TTL) : 0;
        if (record.signature === signature) return;
        record.target = data;
        record.signature = signature;
        record.grantSignature = JSON.stringify(grant);
        if (userId === game.user.id || data.pinned) record.current = data;
        this.#renderSource(userId, record);
    }

    #renderSource(userId, record) {
        const data = record.current;
        const signature = `${Math.round(data.x)}:${Math.round(data.y)}:${Math.round(data.rotation)}`;
        if (record.renderSignature === signature) return;
        try {
            record.source.initialize(lightData(record.grant, data, canvas.dimensions.size, canvas.level.elevation.base));
            record.source.add();
            record.renderSignature = signature;
            this.#refresh();
        } catch (error) {
            this.#remove(userId);
            log.warn("spotlight: source failed", error);
        }
    }

    #refresh() {
        if (canvas.ready) canvas.perception.update({ refreshLighting: true, refreshVision: true });
    }

    #remove(userId) {
        const record = this.#sources.get(userId);
        if (!record) return;
        clearTimeout(record.timer);
        record.source.destroy();
        this.#sources.delete(userId);
        this.#refresh();
    }

    #clear() {
        for (const userId of [...this.#sources.keys()]) this.#remove(userId);
    }
}

export const spotlight = new SpotlightRuntime();

// socketlib передаёт отправителя в контексте; отсутствие отправителя не разрешает показ.
defineSocketHandler(SIGNAL, function(data) {
    spotlight.receive(this?.socketdata?.userId, data);
});
