// Court94 shot charts (Stage 1): recording shot locations for our team and
// the opponent, and the shot chart section of a game's Summary.
//
// How it fits the tracker (script.js):
// - The stat is always recorded first, exactly as before. Then the shot is
//   added to liveGameState.shots WITHOUT a location, in the same save, and the
//   court opens. If Court94 closes before the coach taps a spot, the stat is
//   kept and the shot simply has no location (the same as Skip).
// - One tap anywhere on the court stores the exact spot and closes it.
// - Undo of a charted action removes exactly its shot (action.shotId).
// - With both charts Off nothing opens and nothing changes.
//
// Data (inside the game, saved with it, in backups and the recovery copy):
//   shotChart:         { team, opponent }  each "off" | "made" | "all"
//   shotChartTracking: [{ period, actionCount, team, opponent }]  every setting
//   shots: [{ id, side: "team" | "opponent", playerId, made, points: 2 | 3,
//             x, y, period, mode, court: "hs" }]
//   x: 0 (left sideline) to 1 (right sideline); y: 0 (baseline) to 1
//   (half-court line); both null when no location was recorded. Zones are
//   worked out from x and y only when a report is shown, never stored.
// A team record keeps the last choices in shotChartPreferences.

const SHOT_CHART_MODES = ["off", "made", "all"];
const SHOT_CHART_COURT = "hs";

// ---------- Court geometry (high school court, basket at the top) ----------
// Feet: x from -25 (left sideline) to 25, y from 0 (baseline) to 42 (half-court).

const SHOT_COURT = (() => {
    const R = 19.75, BY = 5.25, D = Math.PI / 180;
    const TH = Math.atan(6 / 13.75), P26 = 71.6 * D, P19 = 53 * D, HALF = 42;
    const ap = (a) => [R * Math.sin(a), BY + R * Math.cos(a)];

    // Arc points on a fixed 1-degree grid, so neighbouring zones share
    // exactly the same edge.
    const arc = (a, b) => {
        const lo = Math.min(a, b), hi = Math.max(a, b), grid = [lo];

        for (let d = Math.ceil(lo / D + 1e-9); d < hi / D - 1e-9; d += 1) {
            grid.push(d * D);
        }

        grid.push(hi);

        if (b < a) {
            grid.reverse();
        }

        return grid.map(ap);
    };

    const side = (s) => {
        const A19 = ap(s * P19);
        const S19 = [s * 25, A19[1] + 2];
        const H = [s * (HALF - BY) * Math.tan(TH), HALF];

        return {
            corner: [[s * 25, 0], [s * 19.75, 0], [s * 19.75, BY]].concat(arc(s * Math.PI / 2, s * P19), [S19]),
            base: [[s * 6, 0], [s * 6, 9]].concat(arc(s * P26, s * Math.PI / 2), [[s * 19.75, 0]]),
            mid: [[s * 6, 9]].concat(arc(s * P26, s * TH), [[s * 6, 19]]),
            wing: [S19, [s * 25, HALF], H].concat(arc(s * TH, s * P19)),
            H
        };
    };

    const L = side(-1), Rt = side(1);

    // Approved 11 zones (owner, 2026-12-09). The numbers are internal only;
    // coaches see the names.
    const zones = [
        { n: 1, name: "Left corner three", three: true, pts: L.corner, at: [-22.4, 8.6] },
        { n: 2, name: "Left baseline two", three: false, pts: L.base, at: [-12.8, 4.6] },
        { n: 3, name: "Paint", three: false, pts: [[-6, 0], [6, 0], [6, 19], [-6, 19]], at: [0, 12.5] },
        { n: 4, name: "Right baseline two", three: false, pts: Rt.base, at: [12.8, 4.6] },
        { n: 5, name: "Right corner three", three: true, pts: Rt.corner, at: [22.4, 8.6] },
        { n: 6, name: "Left wing midrange", three: false, pts: L.mid, at: [-11.6, 15.2] },
        { n: 7, name: "Right wing midrange", three: false, pts: Rt.mid, at: [11.6, 15.2] },
        { n: 8, name: "Central midrange", three: false, pts: [[-6, 19], [6, 19]].concat(arc(TH, -TH)), at: [0, 21.6] },
        { n: 9, name: "Left wing three", three: true, pts: L.wing, at: [-19.6, 30] },
        { n: 10, name: "Top of the key three", three: true, pts: [ap(-TH), L.H, Rt.H].concat(arc(TH, -TH)), at: [0, 34] },
        { n: 11, name: "Right wing three", three: true, pts: Rt.wing, at: [19.6, 30] }
    ];

    const circle = (cx, cy, r, a, b, step) => {
        const out = [];

        for (let t = a; t <= b + 1e-9; t += step) {
            out.push([cx + r * Math.sin(t * D), cy + r * Math.cos(t * D)]);
        }

        return out;
    };

    const lines = [
        { pts: [[-25, 0], [25, 0], [25, 42], [-25, 42], [-25, 0]], w: 3 },
        { pts: [[-6, 0], [-6, 19], [6, 19], [6, 0]], w: 2.5 },
        { pts: [[-R, 0], [-R, BY]].concat(circle(0, BY, R, -90, 90, 2), [[R, BY], [R, 0]]), w: 2.5 },
        { pts: circle(0, 19, 6, -90, 90, 6), w: 2.5 },
        { pts: circle(0, 19, 6, 90, 270, 6), w: 2, dash: true },
        { pts: circle(0, 42, 6, 90, 270, 6), w: 2.5 },
        { pts: [[-3, 4], [3, 4]], w: 4 },
        { pts: [[0, 4], [0, 4.5]], w: 2.5 }
    ];

    [-1, 1].forEach((s) => {
        lines.push({ pts: [[s * 6, 7], [s * 6.67, 7], [s * 6.67, 8], [s * 6, 8]], w: 2 });
        [11.17, 14.33, 17.5].forEach((y) => lines.push({ pts: [[s * 6, y], [s * 6.67, y]], w: 2 }));
        lines.push({ pts: [[s * 25, 28], [s * 23, 28]], w: 2 });
    });

    return { zones, lines, rim: [0, BY] };
})();

function isPointInShotZone(x, y, pts) {
    let inside = false;

    for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
        const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];

        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
            inside = !inside;
        }
    }

    return inside;
}

// The zone of a stored position (x, y from 0 to 1), or null without one.
function getShotZone(shot) {
    if (!shot || typeof shot.x !== "number" || typeof shot.y !== "number") {
        return null;
    }

    const fx = shot.x * 50 - 25;
    const fy = shot.y * 42;

    for (const zone of SHOT_COURT.zones) {
        if (isPointInShotZone(fx, fy, zone.pts)) {
            return zone;
        }
    }

    // Exactly on a boundary line: the nearest zone.
    let best = null, bestDistance = Infinity;

    for (const zone of SHOT_COURT.zones) {
        const distance = Math.hypot(fx - zone.at[0], fy - zone.at[1]);

        if (distance < bestDistance) {
            bestDistance = distance;
            best = zone;
        }
    }

    return best;
}

// SVG of the half court. viewBox units: 10 per foot, plus a 1 ft margin.
const SHOT_VIEW_W = 520;
const SHOT_VIEW_H = 440;

function shotViewX(x) {
    return (260 + x * 10).toFixed(1);
}

function shotViewY(y) {
    return (10 + y * 10).toFixed(1);
}

function shotPath(pts, close) {
    return "M" + pts.map((p) => `${shotViewX(p[0])} ${shotViewY(p[1])}`).join(" L") + (close ? " Z" : "");
}

// options: { zoneFills: {n: colour}, zoneText: {n: {text, color}}, shots, faintZones }
function buildShotCourtSvg(options = {}) {
    const zoneMarkup = SHOT_COURT.zones
        .map((zone) => {
            const fill = options.zoneFills?.[zone.n] || "none";
            const stroke = options.zoneFills ? "#ffffff" : "rgba(11, 58, 111, 0.28)";
            const width = options.zoneFills ? 2.5 : 1.5;
            const dash = options.zoneFills ? "" : ` stroke-dasharray="7 6"`;

            return `<path d="${shotPath(zone.pts, true)}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"${dash} stroke-linejoin="round"></path>`;
        })
        .join("");

    const lineMarkup = SHOT_COURT.lines
        .map((line) => `<path d="${shotPath(line.pts, false)}" fill="none" stroke="#0b3a6f" stroke-width="${line.w}"${line.dash ? ` stroke-dasharray="6 6"` : ""} stroke-linecap="round" stroke-linejoin="round"></path>`)
        .join("");

    const textMarkup = options.zoneText
        ? SHOT_COURT.zones
              .map((zone) => {
                  const label = options.zoneText[zone.n];

                  if (!label) {
                      return "";
                  }

                  return `<text x="${shotViewX(zone.at[0])}" y="${(Number(shotViewY(zone.at[1])) + 6).toFixed(1)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="${label.size || 17}" font-weight="800" fill="${label.color}">${escapeShotText(label.text)}</text>`;
              })
              .join("")
        : "";

    const dotMarkup = (options.shots || [])
        .filter((shot) => typeof shot.x === "number" && typeof shot.y === "number")
        .map((shot) => {
            const colour = shot.side === "opponent" ? "#b42318" : "#0b3a6f";
            const cx = shotViewX(shot.x * 50 - 25), cy = shotViewY(shot.y * 42);

            return shot.made
                ? `<circle cx="${cx}" cy="${cy}" r="6" fill="${colour}" stroke="#ffffff" stroke-width="1.5"></circle>`
                : `<circle cx="${cx}" cy="${cy}" r="5.5" fill="#ffffff" stroke="${colour}" stroke-width="2.5"></circle>`;
        })
        .join("");

    return `
        <rect x="0" y="0" width="${SHOT_VIEW_W}" height="${SHOT_VIEW_H}" fill="#e9eef5"></rect>
        <path d="${shotPath([[-25, 0], [25, 0], [25, 42], [-25, 42]], true)}" fill="#fbf6ea"></path>
        ${zoneMarkup}
        ${lineMarkup}
        <circle cx="${shotViewX(0)}" cy="${shotViewY(SHOT_COURT.rim[1])}" r="7.5" fill="none" stroke="#b42318" stroke-width="2.5"></circle>
        ${textMarkup}
        ${dotMarkup}
    `;
}

function escapeShotText(text) {
    return typeof escapeHtml === "function"
        ? escapeHtml(text ?? "")
        : String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---------- Settings ----------

function normalizeShotChartMode(value) {
    return SHOT_CHART_MODES.includes(value) ? value : "off";
}

function getShotChartSetting(game, side) {
    return normalizeShotChartMode(game?.shotChart?.[side]);
}

// The choices to show in Game Setup: the team's last ones (older team records
// have none: Off).
function getTeamShotChartPreferences(team) {
    const saved = team?.shotChartPreferences;

    return {
        team: normalizeShotChartMode(saved?.team),
        opponent: normalizeShotChartMode(saved?.opponent)
    };
}

const SHOT_CHART_CHOICE_LABELS = [
    ["off", "Off"],
    ["made", "Made shots only"],
    ["all", "Made and missed shots"]
];

function renderShotChartChoices(choices) {
    const container = document.getElementById("gameShotChartChoices");

    if (!container) {
        return;
    }

    const group = (side, title) => `
        <div class="shotChartChoiceGroup">
            <span class="shotChartChoiceTitle">${title}</span>
            <div class="shotChartChoiceRow" role="radiogroup" aria-label="${title}">
                ${SHOT_CHART_CHOICE_LABELS.map(([value, label]) => `
                    <label class="shotChartChoice shotChartChoice-${side}">
                        <input type="radio" name="shotChart-${side}" value="${value}" ${choices[side] === value ? "checked" : ""}>
                        <span>${label}</span>
                    </label>
                `).join("")}
            </div>
            <p class="shotChartChoiceNote" data-shot-chart-note="${side}"></p>
        </div>
    `;

    container.innerHTML =
        group("team", "Our Team Shot Chart") +
        group("opponent", "Opponent Shot Chart");

    if (!container.dataset.connected) {
        container.dataset.connected = "true";
        container.addEventListener("change", () => updateShotChartChoiceNotes(true));
    }

    updateShotChartChoiceNotes(false);
}

function readShotChartChoices() {
    const read = (side) =>
        normalizeShotChartMode(
            document.querySelector(`input[name="shotChart-${side}"]:checked`)?.value
        );

    return { team: read("team"), opponent: read("opponent") };
}

// The notes under the choices, and the stat choices each one needs.
function updateShotChartChoiceNotes(applyToStats) {
    const choices = readShotChartChoices();
    const notes = {
        team:
            choices.team === "all"
                ? "Individual Shooting Stats is on: made and missed shots use the MISS 2 and MISS 3 buttons on the player cards."
                : choices.team === "made"
                    ? "The court opens after a made 2 or 3."
                    : "",
        opponent:
            choices.opponent === "all"
                ? "Opponent Scoring is on, and red MISS 2 and MISS 3 buttons are added."
                : choices.opponent === "made"
                    ? "Opponent Scoring is on: the court opens after the red +2 and +3."
                    : ""
    };

    Object.entries(notes).forEach(([side, text]) => {
        const note = document.querySelector(`[data-shot-chart-note="${side}"]`);

        if (note) {
            note.textContent = text;
            note.hidden = !text;
        }
    });

    if (!applyToStats) {
        return;
    }

    const tick = (selector) => {
        const box = document.querySelector(selector);

        if (box && !box.checked) {
            box.checked = true;
        }
    };

    if (choices.team === "all") {
        tick('[data-game-player-stat="points"]');
        tick('[data-game-player-stat="individualShooting"]');
    }

    if (choices.team !== "off") {
        tick('[data-game-player-stat="points"]');
    }

    if (choices.opponent !== "off") {
        tick('[data-game-team-stat="opponentScoring"]');
    }
}

// Adds the stats a chosen chart needs to the game's stat lists (in place),
// in case one was unticked after choosing the chart.
function applyShotChartRequirements(choices, teamStatKeys, playerStatKeys) {
    const add = (list, key) => {
        if (!list.includes(key)) {
            list.push(key);
        }
    };

    if (choices.team !== "off") {
        add(playerStatKeys, "points");
    }

    if (choices.team === "all") {
        add(playerStatKeys, "individualShooting");
    }

    if (choices.opponent !== "off") {
        add(teamStatKeys, "opponentScoring");
    }
}

// A new game: its settings and an empty chart. With both charts Off the game
// is saved exactly as before (no shot chart fields at all).
function startShotChart(state, choices) {
    if (choices.team === "off" && choices.opponent === "off") {
        return;
    }

    state.shotChart = { team: choices.team, opponent: choices.opponent };
    state.shotChartTracking = [
        { period: state.period, actionCount: 0, team: choices.team, opponent: choices.opponent }
    ];
    state.shots = [];
}

// Edit Game Setup: a change is noted with the period and the moment; shots
// already charted are kept whatever the new settings.
function updateShotChartSettings(state, choices, actionCount) {
    const before = {
        team: getShotChartSetting(state, "team"),
        opponent: getShotChartSetting(state, "opponent")
    };

    // Nothing chosen and nothing charted before: the game stays as it was.
    if (before.team === choices.team && before.opponent === choices.opponent) {
        return;
    }

    if (!Array.isArray(state.shots)) {
        state.shots = [];
    }

    if (!Array.isArray(state.shotChartTracking)) {
        // Charts were off until now (or the game began before shot charts).
        state.shotChartTracking = [{
            period: state.gameFormat === "Halves" ? "1st Half" : "Q1",
            actionCount: 0,
            team: "off",
            opponent: "off"
        }];
    }

    state.shotChart = { team: choices.team, opponent: choices.opponent };
    state.shotChartTracking.push({
        period: state.period,
        actionCount,
        team: choices.team,
        opponent: choices.opponent
    });
}

// Remembers the choices in the team record for its next game. Not critical:
// if saving fails the team is left exactly as it was.
function rememberShotChartChoices(team, choices) {
    if (!team || typeof saveTeams !== "function") {
        return;
    }

    const current = getTeamShotChartPreferences(team);

    // Unchanged (including a team that has never used shot charts and keeps
    // them Off): the team record is not touched.
    if (current.team === choices.team && current.opponent === choices.opponent) {
        return;
    }

    const previous = team.shotChartPreferences;
    const hadPreferences = Object.prototype.hasOwnProperty.call(team, "shotChartPreferences");

    team.shotChartPreferences = { team: choices.team, opponent: choices.opponent };

    if (!saveTeams()) {
        if (hadPreferences) {
            team.shotChartPreferences = previous;
        } else {
            delete team.shotChartPreferences;
        }
    }
}

// ---------- Recording ----------

// Called by the tracker right after it records a shot and before it saves.
// info: { side: "team" | "opponent", playerId, made, points }
function noteChartedShot(action, info) {
    if (!liveGameState || !action || ![2, 3].includes(info.points)) {
        return null;
    }

    const mode = getShotChartSetting(liveGameState, info.side);

    if (mode === "off" || (mode === "made" && !info.made)) {
        return null;
    }

    if (!Array.isArray(liveGameState.shots)) {
        liveGameState.shots = [];
    }

    const shot = {
        id: crypto.randomUUID(),
        side: info.side,
        playerId: info.playerId || null,
        made: Boolean(info.made),
        points: info.points,
        x: null,
        y: null,
        period: liveGameState.period,
        mode,
        court: SHOT_CHART_COURT
    };

    liveGameState.shots.push(shot);
    action.shotId = shot.id;
    openShotLocation(shot);

    return shot;
}

// Undo: the action's shot goes with it.
function removeShotForAction(action) {
    if (!action?.shotId || !liveGameState || !Array.isArray(liveGameState.shots)) {
        return;
    }

    liveGameState.shots = liveGameState.shots.filter((shot) => shot.id !== action.shotId);

    if (shotLocation.shotId === action.shotId) {
        closeShotLocation(false);
    }
}

// ---------- The court after a shot ----------

const SHOT_TAP_GUARD_MS = 300;       // taps right after it opens: a double tap
const SHOT_SHIELD_MS = 250;          // after it closes: the second tap of a double tap

const shotLocation = { shotId: null, openedAt: 0, shieldTimer: null };

function getShotLayer() {
    let layer = document.getElementById("shotLocationLayer");

    if (layer) {
        return layer;
    }

    layer = document.createElement("div");
    layer.id = "shotLocationLayer";
    layer.className = "shotLayer";
    layer.hidden = true;
    layer.innerHTML = `
        <div class="shotLayerBar">
            <div class="shotLayerWho">
                <strong id="shotLayerShooter"></strong>
                <span id="shotLayerResult" class="shotLayerResult"></span>
            </div>
            <button id="shotLayerSkip" class="shotLayerSkip" type="button">Skip</button>
        </div>
        <div class="shotLayerCourtArea">
            <svg id="shotLayerCourt" class="shotLayerCourt" viewBox="0 0 ${SHOT_VIEW_W} ${SHOT_VIEW_H}" role="img" aria-label="Half court: tap where the shot was taken">${buildShotCourtSvg()}</svg>
        </div>
    `;

    const shield = document.createElement("div");
    shield.id = "shotTapShield";
    shield.className = "shotTapShield";
    shield.hidden = true;

    document.body.appendChild(layer);
    document.body.appendChild(shield);

    layer.querySelector("#shotLayerCourt").addEventListener("click", onShotCourtTap);
    layer.querySelector("#shotLayerSkip").addEventListener("click", () => {
        if (Date.now() - shotLocation.openedAt < SHOT_TAP_GUARD_MS) {
            return;
        }

        closeShotLocation(true);
    });

    window.addEventListener("resize", sizeShotCourt);
    window.visualViewport?.addEventListener("resize", sizeShotCourt);

    return layer;
}

// The court as large as the screen allows, proportions unchanged.
function sizeShotCourt() {
    const layer = document.getElementById("shotLocationLayer");

    if (!layer || layer.hidden) {
        return;
    }

    const area = layer.querySelector(".shotLayerCourtArea");
    const court = layer.querySelector("#shotLayerCourt");
    const style = getComputedStyle(area);
    const width = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const scale = Math.max(0.1, Math.min(width / SHOT_VIEW_W, height / SHOT_VIEW_H));

    court.style.width = `${Math.floor(SHOT_VIEW_W * scale)}px`;
    court.style.height = `${Math.floor(SHOT_VIEW_H * scale)}px`;
}

function describeShooter(shot) {
    if (shot.side === "opponent") {
        return liveGameState?.opponent || "Opponent";
    }

    if (!shot.playerId) {
        return "Team (shooter not known)";
    }

    const player = (typeof getSelectedTeam === "function" ? getSelectedTeam() : null)
        ?.roster?.find((item) => item.id === shot.playerId);

    return player ? `#${player.number || "—"} ${player.name}` : "Player";
}

function openShotLocation(shot) {
    const layer = getShotLayer();

    shotLocation.shotId = shot.id;
    shotLocation.openedAt = Date.now();

    layer.querySelector("#shotLayerShooter").textContent = describeShooter(shot);

    const result = layer.querySelector("#shotLayerResult");
    result.textContent = `${shot.made ? "MADE" : "MISSED"} ${shot.points}`;
    result.className = `shotLayerResult ${shot.made ? "isMade" : "isMissed"} ${shot.side === "opponent" ? "isOpponent" : "isTeam"}`;

    layer.hidden = false;
    document.body.classList.add("shotLayerOpen");
    sizeShotCourt();
}

function closeShotLocation(withShield) {
    const layer = document.getElementById("shotLocationLayer");

    shotLocation.shotId = null;

    if (layer) {
        layer.hidden = true;
    }

    document.body.classList.remove("shotLayerOpen");

    // A quick second tap must not reach the tracker underneath.
    const shield = document.getElementById("shotTapShield");

    if (withShield && shield) {
        shield.hidden = false;
        clearTimeout(shotLocation.shieldTimer);
        shotLocation.shieldTimer = setTimeout(() => {
            shield.hidden = true;
        }, SHOT_SHIELD_MS);
    }
}

function onShotCourtTap(event) {
    if (!shotLocation.shotId || Date.now() - shotLocation.openedAt < SHOT_TAP_GUARD_MS) {
        return;
    }

    // The court's drawn area (the SVG keeps its proportions inside its box).
    const court = event.currentTarget;
    const rect = court.getBoundingClientRect();
    const scale = Math.min(rect.width / SHOT_VIEW_W, rect.height / SHOT_VIEW_H);
    const offsetX = (rect.width - SHOT_VIEW_W * scale) / 2;
    const offsetY = (rect.height - SHOT_VIEW_H * scale) / 2;
    const vx = (event.clientX - rect.left - offsetX) / scale;
    const vy = (event.clientY - rect.top - offsetY) / scale;
    const feetX = Math.max(-25, Math.min(25, (vx - 260) / 10));
    const feetY = Math.max(0, Math.min(42, (vy - 10) / 10));
    const shot = (liveGameState?.shots || []).find((item) => item.id === shotLocation.shotId);

    if (shot) {
        shot.x = Number(((feetX + 25) / 50).toFixed(4));
        shot.y = Number((feetY / 42).toFixed(4));

        if (typeof saveLiveGameState === "function") {
            saveLiveGameState();
        }
    }

    closeShotLocation(true);
}

// ---------- The Summary's shot chart section ----------

const shotReportIds = {
    live: { card: "liveSummaryShotChartCard", body: "liveSummaryShotChart" },
    screen: { card: "summaryShotChartCard", body: "summaryShotChart" }
};

const shotReportState = {
    live: { key: null, side: "team", player: "all", period: "game" },
    screen: { key: null, side: "team", player: "all", period: "game" }
};

// What the court shows, the same choices for both teams (Season Shot Charts'
// displays without points per game). Total points first. The choice is kept
// between games, and between the live Summary and saved games, until Court94
// is closed (owner decisions, December 13, 2026).
const GAME_SHOT_DISPLAYS = [
    ["total", "Total points"],
    ["fg", "FG%"],
    ["madeAtt", "Made / attempted"],
    ["locations", "Shot locations"]
];

let gameShotDisplay = "total";

const shotReportArgs = {};

function hasShotChart(game) {
    return Boolean(
        (Array.isArray(game?.shots) && game.shots.length) ||
        getShotChartSetting(game, "team") !== "off" ||
        getShotChartSetting(game, "opponent") !== "off" ||
        (Array.isArray(game?.shotChartTracking) &&
            game.shotChartTracking.some((entry) => entry?.team !== "off" || entry?.opponent !== "off"))
    );
}

// Coverage of one side for the whole game: "complete" (made and missed all
// game), "made" (made shots only all game), "partial" (changed during the
// game, or on for part of it), "off".
function getShotCoverage(game, side) {
    const tracking = Array.isArray(game.shotChartTracking) && game.shotChartTracking.length
        ? game.shotChartTracking
        : [{ team: getShotChartSetting(game, "team"), opponent: getShotChartSetting(game, "opponent") }];
    const modes = tracking.map((entry) => normalizeShotChartMode(entry?.[side]));
    const unique = [...new Set(modes)];

    if (unique.length === 1) {
        return unique[0] === "all" ? "complete" : unique[0];
    }

    return unique.every((mode) => mode === "off") ? "off" : "partial";
}

// The periods in which a side's chart was on (for "Partial" labels).
function getShotChartPeriodsOn(game, side, periods) {
    const tracking = Array.isArray(game.shotChartTracking) ? game.shotChartTracking : [];
    const on = new Set();

    tracking.forEach((entry, index) => {
        if (normalizeShotChartMode(entry?.[side]) === "off") {
            return;
        }

        const start = periods.indexOf(entry.period);
        const next = tracking[index + 1];
        const end = next ? periods.indexOf(next.period) : periods.length - 1;

        for (let i = Math.max(0, start); i <= Math.max(start, end); i += 1) {
            if (periods[i]) {
                on.add(periods[i]);
            }
        }
    });

    return periods.filter((period) => on.has(period));
}

function renderShotChartReport(view, game, team, periods) {
    const ids = shotReportIds[view];
    const card = ids && document.getElementById(ids.card);
    const body = ids && document.getElementById(ids.body);

    if (!card || !body) {
        return;
    }

    // Games without a shot chart look exactly as before.
    if (!hasShotChart(game)) {
        card.hidden = true;
        body.innerHTML = "";
        return;
    }

    card.hidden = false;
    shotReportArgs[view] = { game, team, periods };

    const state = shotReportState[view];
    const key = String(game.id || game.completedGameId || "live");

    if (state.key !== key) {
        Object.assign(state, { key, side: "team", player: "all", period: "game" });
    }

    if (state.period !== "game" && !periods.includes(state.period)) {
        state.period = "game";
    }

    if (!body.dataset.connected) {
        body.dataset.connected = "true";
        body.addEventListener("click", (event) => {
            const button = event.target.closest("[data-shot-report]");

            if (!button) {
                return;
            }

            const raw = button.dataset.shotReport;
            const field = raw.slice(0, raw.indexOf(":"));
            const value = raw.slice(raw.indexOf(":") + 1);
            const current = shotReportState[view];

            if (field === "display") {
                if (GAME_SHOT_DISPLAYS.some(([key]) => key === value)) {
                    gameShotDisplay = value;
                }
            } else if (["side", "player", "period"].includes(field)) {
                current[field] = value;
            }

            if (field === "side") {
                current.player = "all";
            }

            const args = shotReportArgs[view];

            if (args) {
                renderShotChartReport(view, args.game, args.team, args.periods);
            }
        });
    }

    body.innerHTML = buildShotReport(game, team, periods, state);
}

function buildShotReport(game, team, periods, state) {
    const isTeam = state.side === "team";
    const shots = (Array.isArray(game.shots) ? game.shots : []).filter((shot) => shot && shot.side === state.side);
    const coverage = getShotCoverage(game, state.side);
    const playerName = (playerId) => {
        if (!playerId) {
            return "Team (shooter not known)";
        }

        const player = team?.roster?.find((item) => item.id === playerId);

        return player ? `#${player.number || "—"} ${player.name}` : "Player";
    };

    // Filters
    const players = [...new Set(shots.map((shot) => shot.playerId || ""))];
    const selected = shots.filter(
        (shot) =>
            (state.period === "game" || shot.period === state.period) &&
            (!isTeam || state.player === "all" || (shot.playerId || "") === state.player)
    );
    const located = selected.filter((shot) => getShotZone(shot));
    const unlocated = selected.filter((shot) => !getShotZone(shot));

    // Zone table. FG% and attempts only from shots charted while misses were
    // charted too ("all"); made-only shots count for points and makes.
    const rows = SHOT_COURT.zones.map((zone) => {
        const inZone = located.filter((shot) => getShotZone(shot).n === zone.n);
        return summarizeShots(inZone, zone.name);
    });
    const noLocationRow = summarizeShots(unlocated, "No location recorded");
    const totals = summarizeShots(selected, "All charted shots");
    const showAttempts = selected.some((shot) => shot.mode === "all");
    const display = gameShotDisplay;

    const coverageLabel = {
        complete: ["Complete", "Made and missed shots were charted for the whole game.", "isComplete"],
        made: ["Made shots only", "Misses were not charted, so there are no shooting percentages.", "isMadeOnly"],
        partial: ["Partial", `Charted in ${getShotChartPeriodsOn(game, state.side, periods).join(", ") || "part of the game"} only. Percentages use only the shots charted while misses were charted too.`, "isPartial"],
        off: ["Not charted", "This team's shot chart was off.", "isOff"]
    }[coverage];

    const chip = (field, value, label, on) =>
        `<button type="button" class="shotReportChip${on ? " isOn" : ""}" data-shot-report="${field}:${escapeShotText(value)}" aria-pressed="${on}">${escapeShotText(label)}</button>`;

    const sideTabs = [
        ["team", "Our Team"],
        ["opponent", game.opponent || "Opponent"]
    ]
        .map(([value, label]) => `<button type="button" class="shotReportTab${value === "opponent" ? " isOpponent" : ""}${state.side === value ? " isOn" : ""}" data-shot-report="side:${value}" aria-pressed="${state.side === value}">${escapeShotText(label)}</button>`)
        .join("");

    const playerChips = isTeam && players.length
        ? `<div class="shotReportChips" role="group" aria-label="Player">
               ${chip("player", "all", "All players", state.player === "all")}
               ${players.map((id) => chip("player", id, playerName(id), state.player === id)).join("")}
           </div>`
        : "";

    const periodChips = `<div class="shotReportChips" role="group" aria-label="Period">
            ${chip("period", "game", "Game", state.period === "game")}
            ${periods.map((period) => chip("period", period, period, state.period === period)).join("")}
        </div>`;

    const displayChips = `<div class="shotReportChips" role="group" aria-label="Show">
            ${GAME_SHOT_DISPLAYS.map(([value, label]) => chip("display", value, label, display === value)).join("")}
        </div>`;

    // The court: the same displays and the same rules for both teams, drawn
    // by the code Season Shot Charts uses. FG% and made / attempted need
    // shots charted while misses were charted too; without them the court
    // says so instead of showing empty percentages.
    let courtOptions = {};
    let emptyMessage = "";

    if ((display === "fg" || display === "madeAtt") && !showAttempts) {
        emptyMessage = "Misses weren't charted for this selection, so there are no shooting percentages or attempts.";
    } else if (display === "locations" && !located.length) {
        emptyMessage = "No charted shots with a location for this selection.";
    } else {
        courtOptions = display === "locations"
            ? { shots: located }
            : buildShotZoneCourtOptions(rows, display, isTeam);
    }

    const colour = isTeam ? "#0b3a6f" : "#b42318";
    const legend = {
        total: "Each zone: field-goal points. Darker = more points. Free throws are not charted.",
        fg: "Each zone: FG% from shots charted while misses were charted. Darker = higher percentage.",
        madeAtt: "Each zone: made / attempted from shots charted while misses were charted. Darker = higher percentage.",
        locations:
            `<span class="shotLegendDot" style="background:${colour}"></span>Made` +
            (showAttempts ? `<span class="shotLegendDot isHollow" style="border-color:${colour}"></span>Missed` : "") +
            ` · ${located.length} shot${located.length === 1 ? "" : "s"} placed`
    }[display];

    // What was charted, and what wasn't.
    const boxScore = getShotBoxScore(game, state.side);
    const madeCount = selected.filter((shot) => shot.made).length;
    const accounting = [
        `${selected.length} charted shot${selected.length === 1 ? "" : "s"} (${madeCount} made)`,
        unlocated.length
            ? `${unlocated.length} without a location: counted below, not placed on the court`
            : "every charted shot has a location",
        state.period === "game" && (!isTeam || state.player === "all") && boxScore
            ? boxScore
            : ""
    ].filter(Boolean).join(" · ");

    const tableRow = (row, extraClass) => `
        <tr class="${extraClass || ""}">
            <th scope="row">${escapeShotText(row.name)}</th>
            <td>${row.points}</td>
            <td>${row.made}</td>
            <td>${row.attempts ? `${row.madeOfAttempts}–${row.attempts}` : "–"}</td>
            <td>${row.attempts ? `${Math.round(100 * row.madeOfAttempts / row.attempts)}%` : "–"}</td>
        </tr>
    `;

    return `
        <div class="shotReportTabs" role="group" aria-label="Team">${sideTabs}</div>
        <div class="shotReportCoverage">
            <span class="shotCoverageBadge ${coverageLabel[2]}">${coverageLabel[0]}</span>
            <span>${escapeShotText(coverageLabel[1])}</span>
        </div>
        ${playerChips}
        ${periodChips}
        ${displayChips}
        ${emptyMessage ? `<p class="lineupEmpty shotReportEmpty">${escapeShotText(emptyMessage)}</p>` : ""}
        <svg class="shotReportCourt" viewBox="0 0 ${SHOT_VIEW_W} ${SHOT_VIEW_H}" role="img" aria-label="Shot chart">${buildShotCourtSvg(courtOptions)}</svg>
        ${emptyMessage ? "" : `<p class="shotReportLegend">${legend}</p>`}
        <p class="shotReportAccounting">${escapeShotText(accounting)}</p>
        <div class="shotReportTableWrap">
            <table class="shotReportTable">
                <thead>
                    <tr>
                        <th scope="col">Zone</th>
                        <th scope="col">Pts</th>
                        <th scope="col">Made</th>
                        <th scope="col">Made–Att</th>
                        <th scope="col">FG%</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map((row) => tableRow(row)).join("")}
                    ${unlocated.length ? tableRow(noLocationRow, "shotRowNoLocation") : ""}
                    ${tableRow(totals, "shotRowTotal")}
                </tbody>
            </table>
        </div>
        ${showAttempts && coverage === "partial" ? `<p class="shotReportNote">Made–Att and FG% use only the shots charted while misses were charted too; points include every charted make.</p>` : ""}
    `;
}

function summarizeShots(shots, name) {
    const withMisses = shots.filter((shot) => shot.mode === "all");

    return {
        name,
        made: shots.filter((shot) => shot.made).length,
        points: shots.filter((shot) => shot.made).reduce((sum, shot) => sum + (shot.points || 0), 0),
        attempts: withMisses.length,
        madeOfAttempts: withMisses.filter((shot) => shot.made).length
    };
}

// Shared by a game's Shot Chart and Season Shot Charts: the shading of each
// zone and the value written in it, for one display ("ppg" needs gameCount;
// "total", "fg", "madeAtt"). rows: summarizeShots() per zone, in
// SHOT_COURT.zones order. Both teams are shown the same way (blue / red).
function buildShotZoneCourtOptions(rows, display, isTeam, gameCount) {
    const ramp = isTeam
        ? ["#e6edf6", "#c3d3e8", "#8eaed3", "#4f7db3", "#0b3a6f"]
        : ["#fbe9e7", "#f5c4be", "#e88a80", "#cf4c3f", "#b42318"];
    const byPercent = display === "fg" || display === "madeAtt";
    const maxPoints = Math.max(1, ...rows.map((row) => row.points));
    const zoneFills = {}, zoneText = {};

    rows.forEach((row, index) => {
        const zone = SHOT_COURT.zones[index];
        const level = byPercent
            ? (row.attempts ? Math.min(4, Math.floor((row.madeOfAttempts / row.attempts) * 5)) : -1)
            : (row.points ? Math.min(4, Math.floor(4.99 * row.points / maxPoints)) : -1);
        let text;

        if (display === "ppg") {
            text = (row.points / gameCount).toFixed(1);
        } else if (display === "total") {
            text = String(row.points);
        } else if (display === "fg") {
            text = row.attempts ? `${Math.round(100 * row.madeOfAttempts / row.attempts)}%` : "–";
        } else {
            text = row.attempts ? `${row.madeOfAttempts}/${row.attempts}` : "–";
        }

        zoneFills[zone.n] = level < 0 ? "#f4f7fb" : ramp[level];
        zoneText[zone.n] = {
            text,
            color: level >= 3 ? "#ffffff" : "#082b52",
            // The corner zones are narrow: long values are drawn smaller.
            size: (zone.n === 1 || zone.n === 5) && text.length >= 5 ? 13 : 17
        };
    });

    return { zoneFills, zoneText };
}

// The game's own field-goal numbers, to compare with the chart (only when
// the chart was complete, so the numbers should match).
function getShotBoxScore(game, side) {
    const coverage = getShotCoverage(game, side);

    if (side === "team") {
        const fieldGoals = game.teamStats?.fieldGoals;

        if (coverage === "complete" && fieldGoals && typeof fieldGoals === "object") {
            return `box score: ${fieldGoals.made}–${fieldGoals.attempted} field goals`;
        }

        return "";
    }

    if (coverage === "complete" || coverage === "made") {
        const made = (game.scoringLog?.events || []).filter(
            (event) => event.type === "against" && (event.points === 2 || event.points === 3)
        ).length;

        return `box score: ${made} made field goals`;
    }

    return "";
}

// ---------- Reports: Season Shot Charts (read-only) ----------
//
// Combines the saved games' shots for a team's season. Nothing is stored:
// every number is worked out from the saved games each time Reports is shown.
//
// Rules (approved Dec 12, 2026):
// - Points per game / Total points: games where that team's chart covered
//   the whole game ("complete", or "made shots only", which records every
//   make). Partially charted games only with the switch on. A player's PPG
//   is divided by those games the player played (zero-point games count).
// - FG% and Made / attempted: only shots charted while misses were charted
//   too (mode "all").
// - Games with that team's chart off are never counted (never zero).
// - Shots without a location count in the totals and their own row, never in
//   a zone.
// - Official games of the selected season by default; All seasons and
//   scrimmages / practices are options.

const SEASON_SHOT_DISPLAYS = [
    ["ppg", "Points per game"],
    ["total", "Total points"],
    ["fg", "FG%"],
    ["madeAtt", "Made / attempted"],
    ["locations", "Shot locations"]
];

const SEASON_SHOT_DEFAULTS = {
    side: "team",
    who: "all",
    display: "ppg",
    allSeasons: false,
    includeUnofficial: false,
    includePartial: false
};

const seasonShotState = { key: null, ...SEASON_SHOT_DEFAULTS };
let seasonShotContext = null;

function seasonShotPlural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// Opponents are grouped by name ignoring capitals and extra spaces.
function getOpponentGroupKey(name) {
    return String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function isOfficialShotGame(game) {
    return typeof isOfficialGame === "function"
        ? isOfficialGame(game)
        : !["Scrimmage", "Practice"].includes(game?.gameType || "Regular Season");
}

// Whether misses were charted for a side at any point in the game.
function hasMissesCharted(game, side) {
    const tracking = Array.isArray(game.shotChartTracking) && game.shotChartTracking.length
        ? game.shotChartTracking
        : [{ team: getShotChartSetting(game, "team"), opponent: getShotChartSetting(game, "opponent") }];

    return tracking.some((entry) => normalizeShotChartMode(entry?.[side]) === "all");
}

function getPlayersWhoPlayedSafely(game) {
    if (typeof getPlayersWhoPlayed === "function") {
        return getPlayersWhoPlayed(game);
    }

    return new Set([...(game.gameStarters || []), ...(game.subbedInPlayerIds || [])]);
}

// All the numbers for one selection. `teamGames` is every saved game of the
// team (any season or type); deleted games are not in it.
function computeSeasonShotChart(team, season, teamGames, choices) {
    const state = { ...SEASON_SHOT_DEFAULTS, ...choices };
    const side = state.side === "opponent" ? "opponent" : "team";

    const inSeason = teamGames.filter(
        (game) => game && (state.allSeasons || (game.season || team.season) === season)
    );
    const unofficialCharted = inSeason.filter(
        (game) => !isOfficialShotGame(game) && getShotCoverage(game, side) !== "off"
    );
    const typed = inSeason.filter((game) => state.includeUnofficial || isOfficialShotGame(game));

    // Opponent groups (with how many games each adds to the numbers).
    const isIncluded = (coverage) =>
        coverage === "complete" || coverage === "made" || (coverage === "partial" && state.includePartial);
    const opponentGroups = new Map();

    if (side === "opponent") {
        typed.forEach((game) => {
            const coverage = getShotCoverage(game, "opponent");

            if (coverage === "off") {
                return;
            }

            const key = getOpponentGroupKey(game.opponent) || "(no name)";
            const group = opponentGroups.get(key) || { key, name: "", date: "", counted: 0, charted: 0 };
            const date = String(game.gameDate || "");

            if (!group.name || date >= group.date) {
                group.name = String(game.opponent || "").trim().replace(/\s+/g, " ") || "Opponent";
                group.date = date;
            }

            group.charted += 1;
            group.counted += isIncluded(coverage) ? 1 : 0;
            opponentGroups.set(key, group);
        });
    }

    const opponentKey = side === "opponent" && state.who.startsWith("opp:") ? state.who.slice(4) : null;
    const scope = opponentKey === null
        ? typed
        : typed.filter((game) => (getOpponentGroupKey(game.opponent) || "(no name)") === opponentKey);

    const counts = { complete: [], made: [], partial: [], off: [] };

    scope.forEach((game) => {
        counts[getShotCoverage(game, side)].push(game);
    });

    const included = scope.filter((game) => isIncluded(getShotCoverage(game, side)));

    // Who: all, one player, or shots whose shooter wasn't known.
    const playerId = side === "team" && state.who !== "all" && state.who !== "unknown" ? state.who : null;
    const shotMatches = (shot) => {
        if (!shot || shot.side !== side) {
            return false;
        }

        if (side === "team" && state.who === "unknown") {
            return !shot.playerId;
        }

        return playerId === null || String(shot.playerId || "") === playerId;
    };

    const games = playerId === null
        ? included
        : included.filter((game) => [...getPlayersWhoPlayedSafely(game)].map(String).includes(playerId));
    const shots = games.flatMap((game) => (Array.isArray(game.shots) ? game.shots : []).filter(shotMatches));
    const fgGames = games.filter((game) => hasMissesCharted(game, side));

    const located = shots.filter((shot) => getShotZone(shot));
    const unlocated = shots.filter((shot) => !getShotZone(shot));
    const rows = SHOT_COURT.zones.map((zone) =>
        summarizeShots(located.filter((shot) => getShotZone(shot).n === zone.n), zone.name)
    );

    // Season box score check (only for the whole team, from the games' own
    // field-goal numbers).
    let boxCheck = null;

    if (state.who === "all") {
        const wholeGames = games.filter((game) => getShotCoverage(game, side) !== "partial");
        const chartedMakes = (game) =>
            (game.shots || []).filter((shot) => shot && shot.side === side && shot.made).length;

        if (side === "team") {
            const withBox = wholeGames.filter(
                (game) => game.teamStats?.fieldGoals && typeof game.teamStats.fieldGoals === "object"
            );
            const complete = withBox.filter((game) => getShotCoverage(game, "team") === "complete");

            if (withBox.length) {
                boxCheck = {
                    games: withBox.length,
                    madeCharted: withBox.reduce((sum, game) => sum + chartedMakes(game), 0),
                    madeBox: withBox.reduce((sum, game) => sum + (Number(game.teamStats.fieldGoals.made) || 0), 0),
                    completeGames: complete.length,
                    attemptsCharted: complete.reduce(
                        (sum, game) => sum + (game.shots || []).filter((shot) => shot && shot.side === "team").length,
                        0
                    ),
                    attemptsBox: complete.reduce(
                        (sum, game) => sum + (Number(game.teamStats.fieldGoals.attempted) || 0),
                        0
                    )
                };
            }
        } else if (wholeGames.length) {
            boxCheck = {
                games: wholeGames.length,
                madeCharted: wholeGames.reduce((sum, game) => sum + chartedMakes(game), 0),
                madeBox: wholeGames.reduce(
                    (sum, game) =>
                        sum +
                        (game.scoringLog?.events || []).filter(
                            (event) => event.type === "against" && (event.points === 2 || event.points === 3)
                        ).length,
                    0
                ),
                completeGames: 0
            };
        }
    }

    return {
        state,
        side,
        inSeasonCount: inSeason.length,
        unofficialCharted,
        opponentGroups: [...opponentGroups.values()].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
        ),
        counts,
        included,
        games,
        fgGames,
        shots,
        located,
        unlocated,
        rows,
        noLocation: summarizeShots(unlocated, "No location recorded"),
        totals: summarizeShots(shots, "All charted shots"),
        boxCheck
    };
}

// The team has a shot chart in at least one saved game (any season or type).
function teamHasChartedGame(teamGames) {
    return teamGames.some((game) => game && hasShotChart(game));
}

function renderSeasonShotChartSection(team, season, teamGames) {
    if (!team || !teamHasChartedGame(teamGames)) {
        seasonShotContext = null;
        return "";
    }

    const key = `${team.id}|${season}`;

    if (seasonShotState.key !== key) {
        Object.assign(seasonShotState, SEASON_SHOT_DEFAULTS, { key });
    }

    seasonShotContext = { team, season, teamGames };

    let data = computeSeasonShotChart(team, season, teamGames, seasonShotState);

    // A chosen player or opponent that no longer has games goes back to All.
    const whoStillListed =
        seasonShotState.who === "all" ||
        (data.side === "team" && seasonShotState.who === "unknown") ||
        (data.side === "opponent" && data.opponentGroups.some((group) => `opp:${group.key}` === seasonShotState.who)) ||
        (data.side === "team" && seasonShotState.who !== "unknown" && !seasonShotState.who.startsWith("opp:"));

    if (!whoStillListed) {
        seasonShotState.who = "all";
        data = computeSeasonShotChart(team, season, teamGames, seasonShotState);
    }

    return buildSeasonShotSection(team, season, teamGames, data);
}

function buildSeasonShotSection(team, season, teamGames, data) {
    const { state, side } = data;
    const isTeam = side === "team";
    const esc = escapeShotText;

    const playerLabel = (id) => {
        const player = team.roster?.find((item) => String(item.id) === String(id));

        return player ? `#${player.number || "—"} ${player.name}` : "Removed player";
    };

    // ---- Who: players or opponents ----
    let whoOptions;

    if (isTeam) {
        const allIncluded = computeSeasonShotChart(team, season, teamGames, { ...state, who: "all" });
        const played = new Map();

        allIncluded.included.forEach((game) => {
            getPlayersWhoPlayedSafely(game).forEach((id) => {
                played.set(String(id), (played.get(String(id)) || 0) + 1);
            });
        });

        // Anyone with a charted shot counts as having played.
        allIncluded.shots.forEach((shot) => {
            if (shot.playerId && !played.has(String(shot.playerId))) {
                played.set(String(shot.playerId), 1);
            }
        });

        const rosterIds = (team.roster || []).map((player) => String(player.id));
        const ids = [
            ...rosterIds.filter((id) => played.has(id)),
            ...[...played.keys()].filter((id) => !rosterIds.includes(id))
        ];
        const hasUnknown = allIncluded.shots.some((shot) => !shot.playerId);

        if (state.who !== "all" && state.who !== "unknown" && !ids.includes(state.who)) {
            ids.push(state.who);
        }

        whoOptions = [
            ["all", `All players (whole team, ${seasonShotPlural(allIncluded.games.length, "game")})`],
            ...ids.map((id) => [id, `${playerLabel(id)} (${seasonShotPlural(played.get(id) || 0, "game")})`]),
            ...(hasUnknown || state.who === "unknown" ? [["unknown", "Shooter not known (team shots)"]] : [])
        ];
    } else {
        const allIncluded = state.who === "all"
            ? data
            : computeSeasonShotChart(team, season, teamGames, { ...state, who: "all" });

        whoOptions = [
            ["all", `All opponents (${seasonShotPlural(allIncluded.games.length, "game")})`],
            ...data.opponentGroups.map((group) => [
                `opp:${group.key}`,
                `${group.name} (${seasonShotPlural(group.counted, "game")}${group.counted < group.charted ? `, ${group.charted - group.counted} partial not included` : ""})`
            ])
        ];
    }

    const whoSelect = `
        <label class="seasonShotWho">
            <span>${isTeam ? "Player" : "Opponent"}</span>
            <select data-season-shot-select="who">
                ${whoOptions
                    .map(([value, label]) => `<option value="${esc(value)}"${value === state.who ? " selected" : ""}>${esc(label)}</option>`)
                    .join("")}
            </select>
        </label>
    `;

    const chip = (field, value, label) => {
        const on = String(state[field]) === String(value);

        return `<button type="button" class="shotReportChip${on ? " isOn" : ""}" data-season-shot="${field}:${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
    };

    const tabs = `
        <div class="shotReportTabs" role="group" aria-label="Team">
            <button type="button" class="shotReportTab${isTeam ? " isOn" : ""}" data-season-shot="side:team" aria-pressed="${isTeam}">Our Team</button>
            <button type="button" class="shotReportTab isOpponent${isTeam ? "" : " isOn"}" data-season-shot="side:opponent" aria-pressed="${!isTeam}">Opponents</button>
        </div>
    `;

    const displayChips = `
        <div class="shotReportChips" role="group" aria-label="Show">
            ${SEASON_SHOT_DISPLAYS.map(([value, label]) => chip("display", value, label)).join("")}
        </div>
    `;

    const optionChips = `
        <div class="seasonShotOptions">
            <div class="shotReportChips" role="group" aria-label="Seasons">
                ${chip("allSeasons", false, season ? `${season} only` : "This season")}
                ${chip("allSeasons", true, "All seasons")}
            </div>
            <div class="shotReportChips" role="group" aria-label="Game types">
                ${chip("includeUnofficial", false, "Official games")}
                ${chip("includeUnofficial", true, "Include scrimmages & practices")}
            </div>
            <div class="shotReportChips" role="group" aria-label="Partially charted games">
                ${chip("includePartial", false, "Whole games only")}
                ${chip("includePartial", true, "Include partially charted games")}
            </div>
        </div>
    `;

    // ---- What the numbers are based on ----
    const { counts } = data;
    const charted = counts.complete.length + counts.made.length + counts.partial.length;
    const gameLabel = (game) =>
        `vs ${game.opponent || "Opponent"}${game.gameDate ? ` (${game.gameDate})` : ""}`;
    const coverageParts = [
        counts.complete.length ? `${counts.complete.length} complete` : "",
        counts.made.length ? `${counts.made.length} made shots only` : "",
        counts.partial.length
            ? `${counts.partial.length} partial (${state.includePartial ? "included" : "not included; see Include partially charted games"})`
            : ""
    ].filter(Boolean);

    const gamesLine =
        `<strong>Games:</strong> ${seasonShotPlural(charted, "game")} charted` +
        (coverageParts.length ? `: ${esc(coverageParts.join(", "))}` : "") +
        "." +
        (counts.off.length ? ` ${seasonShotPlural(counts.off.length, "game")} not charted (not counted).` : "") +
        (!state.includeUnofficial && data.unofficialCharted.length
            ? ` ${data.unofficialCharted.length === 1 ? "1 charted scrimmage or practice" : `${data.unofficialCharted.length} charted scrimmages or practices`} left out.`
            : "");

    const whoName = isTeam
        ? state.who === "all"
            ? "the team"
            : state.who === "unknown"
              ? "team shots (shooter not known)"
              : playerLabel(state.who)
        : state.who === "all"
          ? "all opponents"
          : data.opponentGroups.find((group) => `opp:${group.key}` === state.who)?.name || "this opponent";

    const usedLine =
        `<strong>Used:</strong> points per game over ${seasonShotPlural(data.games.length, "game")}` +
        (isTeam && isSeasonShotPlayerChoice(state) ? ` ${esc(playerLabel(state.who))} played` : "") +
        `; FG% and made / attempted from ${seasonShotPlural(data.fgGames.length, "game")} with misses charted.`;

    const locationLine = data.unlocated.length
        ? `<strong>Locations:</strong> ${seasonShotPlural(data.unlocated.length, "charted shot")} without a location ` +
          `(${data.noLocation.made} made, ${seasonShotPlural(data.noLocation.points, "point")}): counted in the totals ` +
          "and the No location row, never placed in a zone."
        : data.shots.length
          ? `<strong>Locations:</strong> every one of the ${seasonShotPlural(data.shots.length, "charted shot")} has a location.`
          : "";

    const notes = [
        `<p class="lineupNote lineupNoteInfo">${gamesLine}<br>${usedLine}${locationLine ? `<br>${locationLine}` : ""}</p>`
    ];

    const partialIncluded = data.games.filter((game) => getShotCoverage(game, side) === "partial");

    if (partialIncluded.length) {
        notes.push(
            `<p class="lineupNote lineupNoteWarn"><strong>Partially charted games included:</strong> ` +
                `${esc(partialIncluded.map(gameLabel).join(", "))}. Only the shots charted while the chart was on ` +
                "are counted from these games, so points per game here are lower than the real scoring.</p>"
        );
    }

    if (state.allSeasons) {
        notes.push(`<p class="lineupNote lineupNoteInfo"><strong>All seasons</strong> are combined.</p>`);
    }

    if (state.includeUnofficial) {
        notes.push(
            `<p class="lineupNote lineupNoteInfo"><strong>Scrimmages and practices are included.</strong> ` +
                "Other season figures in Reports use official games only.</p>"
        );
    }

    // ---- The court ----
    const gameCount = data.games.length;
    const hasAttempts = data.rows.some((row) => row.attempts) || data.noLocation.attempts > 0;
    let courtOptions = {};
    let emptyMessage = "";

    if (!gameCount) {
        emptyMessage = charted
            ? "No games are counted with these choices. Partially charted games can be added with Include partially charted games."
            : `No charted games for ${whoName} with these choices.`;
    } else if ((state.display === "fg" || state.display === "madeAtt") && !hasAttempts) {
        emptyMessage = "No games with misses charted yet, so there are no shooting percentages or attempts for this selection.";
    } else if (state.display === "locations" && !data.located.length) {
        emptyMessage = "No charted shots with a location for this selection.";
    }

    if (gameCount && !emptyMessage) {
        courtOptions = state.display === "locations"
            ? { shots: data.located }
            : buildShotZoneCourtOptions(data.rows, state.display, isTeam, gameCount);
    }

    const colour = isTeam ? "#0b3a6f" : "#b42318";
    const legend = {
        ppg: `Each zone: field-goal points per game (${seasonShotPlural(gameCount, "game")}). Darker = more points. Free throws are not charted.`,
        total: `Each zone: field-goal points in ${seasonShotPlural(gameCount, "game")}. Darker = more points. Free throws are not charted.`,
        fg: `Each zone: FG% from ${seasonShotPlural(data.fgGames.length, "game")} with misses charted. Darker = higher percentage.`,
        madeAtt: `Each zone: made / attempted from ${seasonShotPlural(data.fgGames.length, "game")} with misses charted. Darker = higher percentage.`,
        locations:
            `<span class="shotLegendDot" style="background:${colour}"></span>Made` +
            (hasAttempts ? `<span class="shotLegendDot isHollow" style="border-color:${colour}"></span>Missed` : "") +
            ` · ${seasonShotPlural(data.located.length, "shot")} placed`
    }[state.display];

    const zoneNote = data.unlocated.length && gameCount
        ? `<p class="shotReportNote">The zones show only shots with a location; ${seasonShotPlural(data.noLocation.points, "point")} from shots without a location are in the table and totals.</p>`
        : "";

    // ---- Table ----
    const ppgCell = (row) => (gameCount ? (row.points / gameCount).toFixed(1) : "–");
    const tableRow = (row, extraClass) => `
        <tr class="${extraClass || ""}">
            <th scope="row">${esc(row.name)}</th>
            <td>${ppgCell(row)}</td>
            <td>${row.points}</td>
            <td>${row.made}</td>
            <td>${row.attempts ? `${row.madeOfAttempts}–${row.attempts}` : "–"}</td>
            <td>${row.attempts ? `${Math.round(100 * row.madeOfAttempts / row.attempts)}%` : "–"}</td>
        </tr>
    `;

    let boxLine = "";

    if (data.boxCheck) {
        const box = data.boxCheck;

        boxLine = `Box score check (${seasonShotPlural(box.games, "whole game")}): ${box.madeCharted} of ${box.madeBox} made field goals charted` +
            (box.completeGames
                ? `; ${box.attemptsCharted} of ${box.attemptsBox} field-goal attempts charted (${seasonShotPlural(box.completeGames, "complete game")})`
                : "") +
            ".";
    }

    const body = !gameCount
        ? `<p class="lineupEmpty">${esc(emptyMessage)}</p>`
        : `
            ${emptyMessage ? `<p class="lineupEmpty">${esc(emptyMessage)}</p>` : ""}
            <svg class="shotReportCourt seasonShotCourt" viewBox="0 0 ${SHOT_VIEW_W} ${SHOT_VIEW_H}" role="img" aria-label="Season shot chart">${buildShotCourtSvg(courtOptions)}</svg>
            ${emptyMessage ? "" : `<p class="shotReportLegend">${legend}</p>`}
            ${zoneNote}
            ${boxLine ? `<p class="shotReportAccounting">${esc(boxLine)}</p>` : ""}
            <div class="shotReportTableWrap">
                <table class="shotReportTable seasonShotTable">
                    <thead>
                        <tr>
                            <th scope="col">Zone</th>
                            <th scope="col">PPG</th>
                            <th scope="col">Pts</th>
                            <th scope="col">Made</th>
                            <th scope="col">Made–Att</th>
                            <th scope="col">FG%</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${data.rows.map((row) => tableRow(row)).join("")}
                        ${data.unlocated.length ? tableRow(data.noLocation, "shotRowNoLocation") : ""}
                        ${tableRow(data.totals, "shotRowTotal")}
                    </tbody>
                </table>
            </div>
            <p class="shotReportNote">PPG = field-goal points per game over ${seasonShotPlural(gameCount, "game")}. Made–Att and FG% use only shots charted while misses were charted too.</p>
        `;

    return `
        <div class="reportSeasonShots" id="seasonShotChartSection" data-side="${side}" data-display="${esc(state.display)}">
            <div class="seasonPlayerHeader">
                <h4>Season Shot Charts</h4>
            </div>
            ${tabs}
            ${whoSelect}
            ${displayChips}
            ${optionChips}
            <div class="lineupNotes">${notes.join("")}</div>
            ${body}
        </div>
    `;
}

function isSeasonShotPlayerChoice(state) {
    return state.side === "team" && state.who !== "all" && state.who !== "unknown";
}

// A button or the player / opponent list changed one choice.
function setSeasonShotChoice(raw) {
    const text = String(raw || "");
    const split = text.indexOf(":");

    if (split < 1) {
        return;
    }

    const field = text.slice(0, split);
    const value = text.slice(split + 1);

    if (field === "side") {
        seasonShotState.side = value === "opponent" ? "opponent" : "team";
        seasonShotState.who = "all";
    } else if (field === "who") {
        seasonShotState.who = value || "all";
    } else if (field === "display") {
        if (SEASON_SHOT_DISPLAYS.some(([key]) => key === value)) {
            seasonShotState.display = value;
        }
    } else if (["allSeasons", "includeUnofficial", "includePartial"].includes(field)) {
        seasonShotState[field] = value === "true";
    }
}

// Rebuilds only the Season Shot Charts section after a choice.
function refreshSeasonShotChartSection() {
    const section = document.getElementById("seasonShotChartSection");

    if (!section || !seasonShotContext) {
        return;
    }

    const { team, season, teamGames } = seasonShotContext;

    section.outerHTML = renderSeasonShotChartSection(team, season, teamGames);
}

// Last line: shotchart.js loaded completely (script.js checks this before using it).
window.court94ShotChartLoaded = true;
