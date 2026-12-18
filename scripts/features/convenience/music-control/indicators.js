import { PROBLEMS } from "./model.js";

/** Сводка не выдаёт отсутствие ответа или попытку восстановления за подтверждённый сбой. */
export function musicStatus(rows) {
    const problems = rows.filter(row => PROBLEMS.has(row.status));
    const statuses = [...new Set(problems.map(row => row.status))];
    if (problems.some(row => row.status !== "noResponse")) return { state: "problem", statuses };
    if (problems.length) return { state: "unknown", statuses };
    if (rows.some(row => row.status === "recovering")) return { state: "recovering", statuses: ["recovering"] };
    return { state: "", statuses: [] };
}

/** Стабильная сортировка сохраняет порядок игроков внутри каждой группы при опросе. */
export function orderMusicUsers(users) {
    return users.map(user => {
        const attention = Boolean(musicStatus(user.rows).state);
        const priority = user.rows.some(row => row.canRepair) ? 0 : attention ? 1 : 2;
        return { ...user, attention, priority };
    }).sort((a, b) => a.priority - b.priority);
}

const icons = { problem: "fa-triangle-exclamation", unknown: "fa-circle-question", recovering: "fa-rotate" };

/** Меняет только собственные элементы и классы; штатные подсказки игроков сохраняются. */
export function updateMusicIndicators(users, { root = document, localize, format, open }) {
    const affected = users.map(user => ({ ...user, ...musicStatus(user.rows) })).filter(user => user.state);
    const summary = affected.length ? format("Attention", { count: affected.length }) : "";
    for (const button of root.querySelectorAll(".lazopt-music-open")) {
        const state = affected.some(user => user.state === "problem") ? "problem"
            : affected.some(user => user.state === "unknown") ? "unknown" : affected.length ? "recovering" : "";
        button.dataset.musicState = state;
        button.title = summary;
        button.dataset.tooltipText = summary;
        let badge = button.querySelector(".lazopt-music-badge");
        if (!state) { badge?.remove(); continue; }
        if (!badge) {
            badge = document.createElement("span");
            badge.className = "lazopt-music-badge";
            button.append(badge);
        }
        badge.replaceChildren();
        const icon = document.createElement("i");
        icon.className = `fa-solid ${icons[state]}`;
        icon.setAttribute("aria-hidden", "true");
        badge.append(icon, document.createTextNode(` ${affected.length}`));
        badge.setAttribute("aria-label", summary);
    }
    for (const row of root.querySelectorAll("#players .player[data-user-id]")) {
        const user = affected.find(user => user.id === row.dataset.userId);
        row.classList.toggle("lazopt-music-player-alert", Boolean(user));
        let badge = row.querySelector(".lazopt-music-player-status");
        if (!user) { badge?.remove(); continue; }
        if (!badge) {
            badge = document.createElement("button");
            badge.type = "button";
            badge.className = "lazopt-music-player-status";
            badge.addEventListener("click", event => { event.stopPropagation(); open(); });
            row.append(badge);
        }
        badge.dataset.musicState = user.state;
        badge.title = `${localize("Music")}: ${user.statuses.map(localize).join(", ")}. ${localize("OpenControl")}`;
        badge.dataset.tooltipText = badge.title;
        badge.setAttribute("aria-label", badge.title);
        badge.replaceChildren();
        const icon = document.createElement("i");
        icon.className = `fa-solid ${icons[user.state]}`;
        icon.setAttribute("aria-hidden", "true");
        badge.append(icon);
    }
}

export function clearMusicIndicators(root = document) {
    root.querySelectorAll(".lazopt-music-player-status").forEach(badge => badge.remove());
    root.querySelectorAll(".lazopt-music-player-alert").forEach(row => row.classList.remove("lazopt-music-player-alert"));
}
