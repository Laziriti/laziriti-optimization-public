import { PlaybackProbe, GRACE_MS, RETRY_MS, PROBLEMS, REPAIRABLE, STATUSES, trackKey, pollInterval } from "./model.js";
import { recoverPlayback } from "./recovery.js";

const validId = value => typeof value === "string" && value.length > 0 && value.length <= 100;
const validTrack = track => track && validId(track.playlistId) && validId(track.soundId)
    && validId(track.revision) && Number.isFinite(track.sampledAt)
    && (track.position === null || (Number.isFinite(track.position) && track.position >= 0));

/** Один запуск мирового контроля. Окружение явно передаётся для проверки обмена между клиентами. */
export class MusicSession {
    probes = new Map();
    reports = new Map();
    requests = new Map();
    epochs = new Map();
    rates = new Map();
    notices = new Map();
    restorers = new Map();
    budgets = new Map();
    alive = true;
    repairing = false;
    serial = 0;

    constructor(env) { this.env = env; }

    enabled() {
        const config = this.env.config();
        return this.alive && config.enabled && (config.monitor || config.autoRecover);
    }

    invalidate(document) {
        const key = `${document.parent.id}/${document.id}`;
        this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
        this.budgets.delete(key);
    }

    document(track) { return this.env.playlists().get(track.playlistId)?.sounds.get(track.soundId); }

    tracks() {
        const tracks = [];
        for (const playlist of this.env.playlists()) for (const document of playlist.sounds) {
            if (!document.playing) continue;
            const key = `${playlist.id}/${document.id}`;
            const sound = document.sound;
            const position = sound?.element ? sound.element.currentTime : sound?.currentTime;
            tracks.push({ playlistId: playlist.id, soundId: document.id,
                revision: `${this.env.id}:${this.epochs.get(key) ?? 0}`,
                position: Number.isFinite(position) ? position : null,
                repeat: document.repeat, sampledAt: this.env.serverNow() });
        }
        return tracks.slice(0, 256);
    }

    send(handler, recipient, data) {
        try { Promise.resolve(this.env.send(handler, recipient, data)).catch(error => this.env.error(error)); }
        catch (error) { this.env.error(error); }
    }

    poll(target = null, selected = null) {
        if (!this.enabled() || !this.env.user().isGM) return;
        const now = this.env.now();
        for (const [id, request] of this.requests) if (now - request.at > 30000) this.requests.delete(id);
        const active = this.env.users().filter(user => user.active && !user.isGM);
        for (const id of this.reports.keys()) if (!active.some(user => user.id === id)) this.reports.delete(id);
        for (const user of active) {
            if (target && user.id !== target) continue;
            const tracks = this.tracks().filter(track => !selected || trackKey(track) === selected);
            const id = `${this.env.id}:${++this.serial}`;
            this.requests.set(id, { userId: user.id, tracks, at: now });
            this.send("musicProbe", user.id, { id, tracks, manual: Boolean(target), issuedAt: this.env.serverNow() });
            if (!this.reports.has(user.id)) this.reports.set(user.id, { at: now, received: false, requestAt: -1, rows: [] });
        }
        this.warn();
        this.env.changed();
    }

    receive(senderId, request) {
        const sender = this.env.users().find(user => user.id === senderId);
        const now = this.env.now();
        if (!this.enabled() || this.env.user().isGM || !sender?.active || !sender.isGM) return;
        if (!request || !validId(request.id) || !Array.isArray(request.tracks) || request.tracks.length > 256
            || !request.tracks.every(validTrack) || typeof request.manual !== "boolean"
            || !Number.isFinite(request.issuedAt) || this.env.serverNow() - request.issuedAt > 30000
            || request.issuedAt - this.env.serverNow() > 5000) return;
        const rateKey = `${senderId}/${request.manual}`;
        if (now - (this.rates.get(rateKey) ?? -Infinity) < 1500) return;
        this.rates.set(rateKey, now);
        let probe = this.probes.get(senderId);
        if (!probe) this.probes.set(senderId, probe = new PlaybackProbe(this.env.now));
        if (!request.manual) probe.prune(request.tracks);
        const primary = this.env.users().find(user => user.isGM && user.active)?.id === senderId;
        const rows = request.tracks.map(track => {
            try {
                return this.#sampleTrack(request, track, probe, primary, now);
            } catch (error) {
                this.env.error(error);
                return { playlistId: track.playlistId, soundId: track.soundId, status: "error", attempts: 0, retryAfter: 0 };
            }
        });
        this.send("musicReport", senderId, { id: request.id, rows });
    }

    #sampleTrack(request, track, probe, primary, now) {
        const key = trackKey(track);
        const document = this.document(track);
        const localTrack = { ...track, revision: `${track.revision}/${this.epochs.get(key) ?? 0}` };
        const row = probe.sample(localTrack, document, this.env.audio(), now);
        const state = probe.state(localTrack, now);
        // Лимит общий для всех ГМов: смена ведущего не выдаёт новые автоматические попытки.
        let budget = this.budgets.get(key);
        if (!budget) this.budgets.set(key, budget = { attempts: 0, lastAttempt: -Infinity });
        state.attempts = budget.attempts;
        state.lastAttempt = budget.lastAttempt;
        // Автоматически исправляет только один ГМ; ручной запрос доступен любому ГМу.
        if (!this.repairing && !this.env.isSeeking?.(document) && (request.manual || (primary && this.env.config().autoRecover))
            && probe.canRepair(localTrack, row.status, now, request.manual)) {
            this.repairing = state.busy = true;
            state.attempts = ++budget.attempts;
            state.lastAttempt = budget.lastAttempt = now;
            const epoch = this.epochs.get(key) ?? 0;
            const path = document.path;
            const channel = document.channel;
            const current = () => this.enabled() && (request.manual || this.env.config().autoRecover)
                && probe.states.get(key) === state
                && this.document(track) === document && document.playing && document.path === path
                && document.channel === channel && (this.epochs.get(key) ?? 0) === epoch;
            const createSound = this.env.createSound ? () => {
                this.restorers.get(document)?.();
                const { sound, restore } = this.env.createSound(document);
                this.restorers.set(document, restore);
                return sound;
            } : undefined;
            void recoverPlayback({ ...track, repeat: document.repeat }, document, { current, now: this.env.serverNow, createSound })
                .then(ok => { if (current()) budget.result = ok ? "retried" : "cancelled"; })
                .catch(error => { if (current()) budget.result = "failed"; this.env.error(error); })
                .finally(() => {
                    this.repairing = state.busy = false;
                    // После восстановления нужен новый замер движения, а не оптимистичный зелёный статус.
                    state.since = state.moved = this.env.now();
                    state.position = state.clock = undefined;
                });
            row.status = "recovering";
        }
        return { playlistId: track.playlistId, soundId: track.soundId, status: row.status,
            attempts: budget.attempts, result: budget.result ?? "",
            retryAfter: Math.max(0, Math.ceil((budget.lastAttempt + RETRY_MS - now) / 1000)) };
    }

    accept(senderId, data) {
        if (!this.enabled() || !this.env.user().isGM || !data || !validId(data.id)) return;
        const request = this.requests.get(data.id);
        if (!request || request.userId !== senderId || this.env.now() - request.at > 30000
            || !Array.isArray(data.rows) || data.rows.length !== request.tracks.length) return;
        const previous = this.reports.get(senderId);
        if (previous && previous.requestAt > request.at) return;
        const rows = [];
        for (const track of request.tracks) {
            const row = data.rows.find(row => row && row.playlistId === track.playlistId && row.soundId === track.soundId);
            if (!row || !STATUSES.includes(row.status) || !Number.isInteger(row.attempts) || row.attempts < 0 || row.attempts > 10000) return;
            rows.push({ ...track, status: row.status, attempts: row.attempts,
                retryAfter: Number.isInteger(row.retryAfter) && row.retryAfter >= 0 && row.retryAfter <= RETRY_MS / 1000 ? row.retryAfter : 0,
                result: ["retried", "failed", "cancelled"].includes(row.result) ? row.result : "" });
        }
        this.reports.set(senderId, { rows, at: this.env.now(), requestAt: request.at, received: true });
        this.requests.delete(data.id);
        this.warn();
        this.env.changed();
    }

    view() {
        const expected = this.tracks();
        return this.env.users().filter(user => user.active && !user.isGM).map(user => {
            const report = this.reports.get(user.id);
            const stale = !report || this.env.now() - report.at > Math.max(GRACE_MS, 3 * pollInterval(this.env.config()));
            const rows = expected.map(track => {
                const actual = report?.rows.find(row => trackKey(row) === trackKey(track) && row.revision === track.revision);
                const status = stale ? "noResponse" : actual?.status ?? "checking";
                const retryAfter = Math.max(0, (actual?.retryAfter ?? 0) - Math.floor((this.env.now() - (report?.at ?? 0)) / 1000));
                return { ...track, status, attempts: actual?.attempts ?? 0, result: actual?.result ?? "",
                    retryAfter, canRepair: !stale && !retryAfter && REPAIRABLE.has(status) };
            });
            return { id: user.id, name: user.name, rows, stale, received: Boolean(report?.received) };
        });
    }

    warn() {
        if (!this.env.config().monitor) return;
        for (const user of this.view()) {
            const problems = user.rows.filter(row => PROBLEMS.has(row.status) || row.status === "recovering");
            const signature = problems.map(row => `${trackKey(row)}:${row.revision}:${row.status}`).sort().join("|");
            const previous = this.notices.get(user.id);
            if (!signature) {
                if (!user.rows.length || user.rows.every(row => row.status === "playing")) this.notices.delete(user.id);
                continue;
            }
            if (previous?.signature === signature || (previous && this.env.now() - previous.at < 60000)) continue;
            this.notices.set(user.id, { signature, at: this.env.now() });
            this.env.warn(user, problems);
        }
    }

    removePeer(id) {
        this.probes.get(id)?.clear();
        this.probes.delete(id);
        this.rates.delete(`${id}/true`);
        this.rates.delete(`${id}/false`);
        this.reports.delete(id);
        this.notices.delete(id);
        for (const [key, request] of this.requests) if (request.userId === id) this.requests.delete(key);
    }

    stop() {
        this.alive = false;
        for (const restore of this.restorers.values()) restore();
        this.restorers.clear();
        for (const probe of this.probes.values()) probe.clear();
        this.probes.clear();
        this.requests.clear();
        this.reports.clear();
        this.epochs.clear();
        this.rates.clear();
        this.notices.clear();
        this.budgets.clear();
    }
}
