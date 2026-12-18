export const STATE_KEY = "sharedTimer.state";
export const ENABLED_KEY = "sharedTimer.enabled";
export const STYLES = ["digital", "bar", "hourglass"];
export const MAX_DURATION = 86400000;
export const emptyTimer = () => ({ id: "", status: "hidden", label: "", style: "digital", duration: 60000,
    remaining: 60000, deadline: 0, wallDeadline: 0, origin: 0 });

export function remainingTime(state, serverNow, wallNow = Date.now()) {
    if (state.status !== "running") return state.remaining;
    // serverTime is uptime, not an epoch. After a world restart use the wall deadline.
    const sameSession = Math.abs(wallNow - serverNow - state.origin) < 60000;
    return Math.max(0, Math.min(MAX_DURATION, sameSession ? state.deadline - serverNow : state.wallDeadline - wallNow));
}

export function transition(state, action, data, serverNow, wallNow = Date.now()) {
    let next = { ...state };
    const remaining = remainingTime(state, serverNow, wallNow);
    if (action === "start") {
        const duration = Number(data.seconds) * 1000;
        if (!Number.isFinite(duration) || duration < 1000 || duration > MAX_DURATION) throw new Error("Duration");
        next = { ...emptyTimer(), id: data.id, status: "running", duration, remaining: duration,
            label: String(data.label ?? "").trim().slice(0, 120), style: STYLES.includes(data.style) ? data.style : "digital" };
    } else if (action === "pause" && state.status === "running" && remaining > 0) {
        next.status = "paused";
        next.remaining = remaining;
    } else if (action === "resume" && state.status === "paused" && remaining > 0) {
        next.status = "running";
    } else if (action === "add" && state.status !== "hidden") {
        next.remaining = Math.min(MAX_DURATION, remaining + 30000);
        next.duration = Math.max(next.duration, next.remaining);
    } else if (action === "hide") return emptyTimer();
    else return next;
    if (next.status === "running") {
        next.deadline = serverNow + next.remaining;
        next.wallDeadline = wallNow + next.remaining;
        next.origin = wallNow - serverNow;
    }
    return next;
}

export function formatTime(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor(seconds / 60) % 60;
    const s = String(seconds % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
