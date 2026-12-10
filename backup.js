// Court94 Backup & Restore
//
// Kept separate from script.js. It reads and writes the same localStorage
// keys the tracker uses (court94Teams, court94Games, court94LiveGameRecovery)
// and, after a successful restore, reloads the tracker's in-memory data so
// nothing stale can be saved over the restored data.
//
// Restore never deletes anything: items are only added, or replaced when the
// coach explicitly chooses "Use backup version" for a conflict.

const BACKUP_APP_NAME = "Court94";
const BACKUP_FORMAT_VERSION = 1;
const BACKUP_MAX_FILE_BYTES = 20 * 1024 * 1024;
const LIVE_GAME_STORAGE_KEY = "court94LiveGameRecovery";
const PRE_RESTORE_STORAGE_KEY = "court94PreRestoreBackup";

let pendingRestorePlan = null;
let restoreSafetyBackupSaved = false;

class BackupFileError extends Error {}

// ---------- Helpers ----------

function isPlainObject(value) {
    return (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
    );
}

function isNonEmptyString(value) {
    return typeof value === "string" && value.trim() !== "";
}

function escapeBackupHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function countLabel(count, singular, plural = `${singular}s`) {
    return `${count} ${count === 1 ? singular : plural}`;
}

// Compares records regardless of the order their fields were saved in.
function stableStringify(value) {
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(",")}]`;
    }

    if (isPlainObject(value)) {
        return `{${Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
            .join(",")}}`;
    }

    return JSON.stringify(value) ?? "null";
}

// Unlike loadTeams()/loadGames(), this throws if saved data is unreadable,
// so a backup or restore never mistakes damaged data for "no data".
function readStoredList(storageKey) {
    const raw = localStorage.getItem(storageKey);

    if (raw === null) {
        return [];
    }

    const parsed = JSON.parse(raw);

    if (parsed === null) {
        return [];
    }

    if (!Array.isArray(parsed)) {
        throw new Error(`Saved data "${storageKey}" is not a list.`);
    }

    return parsed;
}

function readRawCourt94Storage() {
    return {
        teams: localStorage.getItem(STORAGE_KEY),
        games: localStorage.getItem(GAMES_STORAGE_KEY),
        liveGame: localStorage.getItem(LIVE_GAME_STORAGE_KEY),
        deleted: localStorage.getItem(DELETED_STORAGE_KEY),
        preRestore: localStorage.getItem(PRE_RESTORE_STORAGE_KEY)
    };
}

function writeRawStorageValue(storageKey, raw) {
    if (raw === null) {
        localStorage.removeItem(storageKey);
    } else {
        localStorage.setItem(storageKey, raw);
    }
}

function restoreRawCourt94Storage(raw) {
    [
        [STORAGE_KEY, raw.teams],
        [GAMES_STORAGE_KEY, raw.games],
        [LIVE_GAME_STORAGE_KEY, raw.liveGame],
        [DELETED_STORAGE_KEY, raw.deleted ?? null],
        [PRE_RESTORE_STORAGE_KEY, raw.preRestore]
    ].forEach(([storageKey, value]) => {
        try {
            writeRawStorageValue(storageKey, value);
        } catch (error) {
            console.error(
                `Court94 could not put back ${storageKey}:`,
                error
            );
        }
    });
}

function describeBackupTeam(team) {
    const name =
        [team.schoolName, team.teamName]
            .filter(Boolean)
            .join(" — ") || "Unnamed team";

    return team.season ? `${name} (${team.season})` : name;
}

function describeBackupGame(game, teamLookup) {
    const team = teamLookup.get(game.teamId);

    return `${team?.teamName || "Team"} vs ${game.opponent || "Opponent"}${
        game.gameDate ? ` · ${game.gameDate}` : ""
    }`;
}

// ---------- Export ----------

// The game in progress is taken from memory, which is the tracker's most
// current copy (a few Undo buttons update memory before localStorage).
function getLiveGameSnapshot() {
    if (!liveGameState) {
        return null;
    }

    return JSON.parse(
        JSON.stringify({
            liveGameState,
            liveActionHistory,
            selectedLivePlayerId,
            selectedTeamId,
            currentGameSetup
        })
    );
}

// Recently Deleted goes into backups too (data.deleted), with each item's
// original deletion date, so a restore onto a wiped iPad keeps it, and keeps
// deleted items deleted. Older versions of Court94 ignore data.deleted.
function getDeletedForBackup() {
    try {
        return { deleted: readDeletedStore().items };
    } catch (error) {
        // Never lose it: an unreadable list goes into the file exactly as stored.
        return { deleted: [], deletedUnreadable: localStorage.getItem(DELETED_STORAGE_KEY) };
    }
}

function buildCourt94Backup() {
    const backupTeams = readStoredList(STORAGE_KEY);
    const backupGames = readStoredList(GAMES_STORAGE_KEY);
    const liveGame = getLiveGameSnapshot();
    const deleted = getDeletedForBackup();

    return {
        app: BACKUP_APP_NAME,
        backupFormat: BACKUP_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        counts: {
            teams: backupTeams.length,
            games: backupGames.length,
            gameInProgress: Boolean(liveGame),
            recentlyDeleted: deleted.deleted.filter((item) => item?.record).length
        },
        data: {
            teams: backupTeams,
            games: backupGames,
            liveGame,
            ...deleted
        }
    };
}

function formatBackupFileTime(date) {
    const pad = (number) => String(number).padStart(2, "0");

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
        date.getDate()
    )}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function downloadCourt94File(fileName, text) {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = fileName;
    link.style.display = "none";

    document.body.appendChild(link);
    link.click();
    link.remove();

    // iPad Safari needs the file link to stay valid for a moment.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function exportCourt94Backup(filePrefix) {
    const backup = buildCourt94Backup();
    const fileName =
        `${filePrefix}-${formatBackupFileTime(new Date())}.json`;

    downloadCourt94File(fileName, JSON.stringify(backup, null, 2));

    return { backup, fileName };
}

function describeBackupCounts(counts) {
    return `${countLabel(counts.teams, "team")}, ${countLabel(
        counts.games,
        "completed game"
    )}${counts.gameInProgress ? ", 1 game in progress" : ""}`;
}

// ---------- Validation ----------
//
// Each team, game and game in progress in a backup is checked on its own.
// A damaged one is held back (not restored) and listed with the reason;
// everything else restores as usual. Nothing is ever repaired or changed:
// an item is restored exactly as it is in the file, or not at all.
//
// Only data Court94 itself never saves is held back: data that crashes the
// Live Tracker, Summary or Reports, or that corrupts statistics (for example
// a count saved as text, so that one more rebound turns "5" into "51").
// Everything any earlier version of Court94 saved is accepted, including:
//   - shooting stats saved as a single number (August 2026), not {made, attempted}
//   - games and teams without the fields added later (game type, season,
//     starters, period stats, scoring log, substitutions, school name...)
//   - players without a jersey number; jersey numbers saved as numbers
//   - blank scores; scores typed as negative or decimal numbers
//   - unknown statistic names, game types and dates; more made than attempted
// Fields that newer versions may add are kept untouched, except that a
// game's "notes" (a planned feature) must be text.
//
// The same checks are meant to guard data downloaded by cloud sync later.

// No real count comes anywhere near this in one game.
const BACKUP_MAX_COUNT = 100000;

// Names that must never be used as an ID or a statistic name.
const BACKUP_RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isReservedKey(value) {
    return BACKUP_RESERVED_KEYS.has(value);
}

function isMissing(value) {
    return value === undefined || value === null;
}

function isOptionalText(value) {
    return isMissing(value) || typeof value === "string";
}

function isOptionalList(value) {
    return isMissing(value) || Array.isArray(value);
}

function isOptionalObject(value) {
    return isMissing(value) || isPlainObject(value);
}

// Counts are never negative: every Undo in every version stops at 0.
function isBackupCount(value) {
    return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= BACKUP_MAX_COUNT
    );
}

// A count, or a shooting stat {made, attempted}.
function isBackupStatValue(value) {
    return (
        isBackupCount(value) ||
        (isPlainObject(value) &&
            isBackupCount(value.made) &&
            isBackupCount(value.attempted))
    );
}

// A saved score: a number, or blank ("" or missing) when none was entered.
function isBackupScore(value) {
    return (
        isMissing(value) ||
        value === "" ||
        (typeof value === "number" && Number.isFinite(value))
    );
}

// One set of statistics: { statName: count or {made, attempted} }.
function getStatsProblem(stats, what) {
    if (!isPlainObject(stats)) {
        return `${what} are not in the expected format`;
    }

    for (const [statKey, value] of Object.entries(stats)) {
        if (isReservedKey(statKey)) {
            return `${what} use a name Court94 never uses ("${statKey}")`;
        }

        if (!isBackupStatValue(value)) {
            return `${what} include a value that isn't a valid number ("${statKey}")`;
        }
    }

    return null;
}

// { playerId: statistics }
function getPlayerStatsProblem(statsById, what) {
    if (!isPlainObject(statsById)) {
        return `${what} are not in the expected format`;
    }

    for (const [playerId, stats] of Object.entries(statsById)) {
        if (isReservedKey(playerId)) {
            return `${what} use a player ID Court94 never uses ("${playerId}")`;
        }

        const problem = getStatsProblem(stats, what);

        if (problem) {
            return problem;
        }
    }

    return null;
}

// { period: something }, checked with checkPeriod. Missing is allowed
// (older games have no period statistics).
function getByPeriodProblem(byPeriod, what, checkPeriod) {
    if (isMissing(byPeriod)) {
        return null;
    }

    if (!isPlainObject(byPeriod)) {
        return `${what} are not in the expected format`;
    }

    for (const [period, value] of Object.entries(byPeriod)) {
        if (isReservedKey(period)) {
            return `${what} use a period name Court94 never uses ("${period}")`;
        }

        const problem = checkPeriod(value, what);

        if (problem) {
            return problem;
        }
    }

    return null;
}

// The statistics, lists and text shared by saved games and the game in
// progress. Newer fields are only checked when they are present.
function getGameContentProblem(game) {
    if (!isNonEmptyString(game.teamId) || isReservedKey(game.teamId)) {
        return "it is missing its team";
    }

    const textFields = [
        "opponent",
        "gameDate",
        "season",
        "gameType",
        "location",
        "gameFormat",
        "shootingCoverage",
        "completedAt",
        "notes"
    ];

    for (const field of textFields) {
        if (!isOptionalText(game[field])) {
            return `its ${field} isn't text`;
        }
    }

    if (!isBackupScore(game.teamScore) || !isBackupScore(game.opponentScore)) {
        return "its final score isn't a number";
    }

    const statProblem =
        getStatsProblem(game.teamStats, "its team statistics") ||
        getPlayerStatsProblem(game.playerStatsById, "its player statistics") ||
        getByPeriodProblem(
            game.teamStatsByPeriod,
            "its team statistics by period",
            getStatsProblem
        ) ||
        getByPeriodProblem(
            game.playerStatsByPeriod,
            "its player statistics by period",
            getPlayerStatsProblem
        ) ||
        (isMissing(game.unknownShooterStats)
            ? null
            : getStatsProblem(
                  game.unknownShooterStats,
                  "its unknown-shooter statistics"
              )) ||
        getByPeriodProblem(
            game.unknownShooterStatsByPeriod,
            "its unknown-shooter statistics by period",
            getStatsProblem
        );

    if (statProblem) {
        return statProblem;
    }

    const listFields = [
        "gameStarters",
        "subbedInPlayerIds",
        "selectedTeamStats",
        "selectedPlayerStats",
        "scoringTracking"
    ];

    for (const field of listFields) {
        if (!isOptionalList(game[field])) {
            return `its ${field} isn't a list`;
        }
    }

    if (!isMissing(game.scoringLog)) {
        const log = game.scoringLog;

        if (
            !isPlainObject(log) ||
            !Array.isArray(log.lineups) ||
            !log.lineups.every(Array.isArray) ||
            !Array.isArray(log.events) ||
            !log.events.every(isPlainObject)
        ) {
            return "its lineup scoring log is damaged";
        }
    }

    return getShotChartDataProblem(game);
}

// Shot charts (shotchart.js): settings, their changes and the shots. All
// optional (older games have none); checked only when present.
const BACKUP_SHOT_CHART_MODES = ["off", "made", "all"];

function isBackupShotChartMode(value) {
    return isMissing(value) || BACKUP_SHOT_CHART_MODES.includes(value);
}

function isBackupShotPosition(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function getShotChartDataProblem(game) {
    if (!isMissing(game.shotChart)) {
        if (
            !isPlainObject(game.shotChart) ||
            !isBackupShotChartMode(game.shotChart.team) ||
            !isBackupShotChartMode(game.shotChart.opponent)
        ) {
            return "its shot chart settings are damaged";
        }
    }

    if (!isMissing(game.shotChartTracking)) {
        if (
            !Array.isArray(game.shotChartTracking) ||
            !game.shotChartTracking.every(
                (entry) =>
                    isPlainObject(entry) &&
                    isOptionalText(entry.period) &&
                    isBackupShotChartMode(entry.team) &&
                    isBackupShotChartMode(entry.opponent)
            )
        ) {
            return "its shot chart settings are damaged";
        }
    }

    if (isMissing(game.shots)) {
        return null;
    }

    if (!Array.isArray(game.shots)) {
        return "its shot chart is damaged";
    }

    const ids = new Set();

    for (const shot of game.shots) {
        const hasPosition = !isMissing(shot?.x) || !isMissing(shot?.y);

        if (
            !isPlainObject(shot) ||
            !isNonEmptyString(shot.id) ||
            isReservedKey(shot.id) ||
            ids.has(shot.id) ||
            (shot.side !== "team" && shot.side !== "opponent") ||
            typeof shot.made !== "boolean" ||
            (shot.points !== 2 && shot.points !== 3) ||
            (hasPosition && !(isBackupShotPosition(shot.x) && isBackupShotPosition(shot.y))) ||
            !isOptionalText(shot.playerId) ||
            isReservedKey(shot.playerId) ||
            !isOptionalText(shot.period) ||
            !isBackupShotChartMode(shot.mode) ||
            !isOptionalText(shot.court)
        ) {
            return "its shot chart is damaged";
        }

        ids.add(shot.id);
    }

    return null;
}

function getTeamProblem(team) {
    if (!isPlainObject(team)) {
        return "it is not in the expected format";
    }

    if (!isNonEmptyString(team.id) || isReservedKey(team.id)) {
        return "it is missing its ID";
    }

    if (typeof team.teamName !== "string") {
        return "it is missing its name";
    }

    if (!isOptionalText(team.schoolName) || !isOptionalText(team.season)) {
        return "its school name or season isn't text";
    }

    if (!Array.isArray(team.roster)) {
        return "it is missing its roster";
    }

    const playerIds = new Set();

    for (const player of team.roster) {
        if (
            !isPlainObject(player) ||
            !isNonEmptyString(player.id) ||
            isReservedKey(player.id)
        ) {
            return "it has a player without a valid ID";
        }

        if (playerIds.has(player.id)) {
            return "it lists the same player twice";
        }

        if (!isOptionalText(player.name)) {
            return "a player's name isn't text";
        }

        if (
            !isOptionalText(player.number) &&
            !(typeof player.number === "number" && Number.isFinite(player.number))
        ) {
            return "a player's jersey number isn't text or a number";
        }

        playerIds.add(player.id);
    }

    if (
        !Array.isArray(team.selectedTeamStats) ||
        !Array.isArray(team.selectedPlayerStats)
    ) {
        return "it is missing its stat choices";
    }

    // Remembered shot chart choices (teams saved before shot charts have none).
    if (
        !isMissing(team.shotChartPreferences) &&
        (!isPlainObject(team.shotChartPreferences) ||
            !isBackupShotChartMode(team.shotChartPreferences.team) ||
            !isBackupShotChartMode(team.shotChartPreferences.opponent))
    ) {
        return "its shot chart choices are damaged";
    }

    return null;
}

function getGameProblem(game) {
    if (!isPlainObject(game)) {
        return "it is not in the expected format";
    }

    if (!isNonEmptyString(game.id) || isReservedKey(game.id)) {
        return "it is missing its ID";
    }

    if (
        !isPlainObject(game.teamStats) ||
        !isPlainObject(game.playerStatsById)
    ) {
        return "it is missing its statistics";
    }

    return getGameContentProblem(game);
}

function getLiveGameProblem(liveGame) {
    if (
        !isPlainObject(liveGame) ||
        !isPlainObject(liveGame.liveGameState)
    ) {
        return "it is not in the expected format";
    }

    const state = liveGame.liveGameState;

    if (
        !isPlainObject(state.teamStats) ||
        !isPlainObject(state.playerStatsById) ||
        !isPlainObject(state.teamStatsByPeriod) ||
        !isPlainObject(state.playerStatsByPeriod)
    ) {
        return "it is missing its statistics";
    }

    if (
        !Array.isArray(state.currentFive) ||
        !isNonEmptyString(state.period)
    ) {
        return "it is missing its lineup or period";
    }

    if (
        !isOptionalText(state.completedGameId) ||
        isReservedKey(state.completedGameId)
    ) {
        return "its game ID isn't valid";
    }

    if (!isOptionalList(state.playerDisplayOrder)) {
        return "its player order isn't a list";
    }

    if (!isOptionalObject(state.summaryDraft)) {
        return "its unfinished summary is damaged";
    }

    if (
        !isOptionalList(liveGame.liveActionHistory) ||
        !(liveGame.liveActionHistory || []).every(isPlainObject)
    ) {
        return "its Undo history is damaged";
    }

    if (
        !isOptionalText(liveGame.selectedLivePlayerId) ||
        !isOptionalText(liveGame.selectedTeamId) ||
        !isOptionalObject(liveGame.currentGameSetup)
    ) {
        return "its game setup is damaged";
    }

    return getGameContentProblem(state);
}

// A short, safe description of an item that may be damaged (any field may
// be missing or the wrong type).
function getSafeBackupText(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }

    if (typeof value !== "string") {
        return "";
    }

    const text = value.trim();

    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function describeDamagedTeam(team) {
    if (!isPlainObject(team)) {
        return "Team (unreadable)";
    }

    const name =
        [getSafeBackupText(team.schoolName), getSafeBackupText(team.teamName)]
            .filter(Boolean)
            .join(" — ") || "Unnamed team";
    const season = getSafeBackupText(team.season);

    return `Team: ${season ? `${name} (${season})` : name}`;
}

function describeDamagedGame(game, teamLookup, prefix = "Game") {
    if (!isPlainObject(game)) {
        return `${prefix} (unreadable)`;
    }

    const team = teamLookup.get(game.teamId);
    const teamName =
        (isPlainObject(team) && getSafeBackupText(team.teamName)) || "Team";
    const opponent = getSafeBackupText(game.opponent) || "Opponent";
    const date = getSafeBackupText(game.gameDate);

    return `${prefix}: ${teamName} vs ${opponent}${date ? ` · ${date}` : ""}`;
}

function parseCourt94Backup(text) {
    if (typeof text !== "string" || text.trim() === "") {
        throw new BackupFileError("This file is empty. Nothing was restored.");
    }

    if (text.length > BACKUP_MAX_FILE_BYTES) {
        throw new BackupFileError(
            "This file is too large to be a Court94 backup. Nothing was restored."
        );
    }

    let backup;

    try {
        backup = JSON.parse(text);
    } catch (error) {
        throw new BackupFileError(
            "This file isn't a Court94 backup. Nothing was restored."
        );
    }

    if (
        !isPlainObject(backup) ||
        backup.app !== BACKUP_APP_NAME ||
        !isPlainObject(backup.data)
    ) {
        throw new BackupFileError(
            "This file isn't a Court94 backup. Nothing was restored."
        );
    }

    if (
        !Number.isInteger(backup.backupFormat) ||
        backup.backupFormat < 1
    ) {
        throw new BackupFileError(
            "This backup's format isn't recognized. Nothing was restored."
        );
    }

    if (backup.backupFormat > BACKUP_FORMAT_VERSION) {
        throw new BackupFileError(
            "This backup was made by a newer version of Court94. Update Court94, then try again. Nothing was restored."
        );
    }

    const backupTeams = backup.data.teams;
    const backupGames = backup.data.games;

    if (!Array.isArray(backupTeams) || !Array.isArray(backupGames)) {
        throw new BackupFileError(
            "This backup is missing its teams or games. Nothing was restored."
        );
    }

    // Each team and game is checked separately (sortBackupRecords), so one
    // damaged item doesn't stop the rest from being restored.
    return backup;
}

// Splits a backup into the items that can be restored and the damaged ones
// that are held back, each with its reason:
//   - an item identical to the one already on this device changes nothing,
//     so it is never called damaged;
//   - a game (or game in progress) whose team is held back is held back too,
//     so no game is left without its team or pointing at players that
//     weren't restored.
function sortBackupRecords(backup, currentTeams, currentGames) {
    const sameAsDevice = (currentList) => {
        const currentById = new Map();

        currentList.forEach((item) => {
            if (isPlainObject(item) && !currentById.has(item.id)) {
                currentById.set(item.id, stableStringify(item));
            }
        });

        return (item) =>
            isPlainObject(item) &&
            currentById.get(item.id) === stableStringify(item);
    };

    const teamOnDevice = sameAsDevice(currentTeams);
    const gameOnDevice = sameAsDevice(currentGames);

    const teamLookup = new Map();

    [...backup.data.teams, ...currentTeams].forEach((team) => {
        if (isPlainObject(team) && typeof team.id === "string") {
            teamLookup.set(team.id, team);
        }
    });

    const damaged = [];
    const teams = [];
    const damagedTeamIds = new Set();

    backup.data.teams.forEach((team) => {
        const problem = teamOnDevice(team) ? null : getTeamProblem(team);

        if (problem) {
            damaged.push({
                kind: "team",
                label: describeDamagedTeam(team),
                reason: problem
            });

            if (isPlainObject(team) && typeof team.id === "string") {
                damagedTeamIds.add(team.id);
            }
        } else {
            teams.push(team);
        }
    });

    // A team is missing only if no undamaged copy of it is being restored.
    teams.forEach((team) => damagedTeamIds.delete(team.id));

    const teamHeldBack = (teamId) => damagedTeamIds.has(teamId);
    const teamReason = "its team in this backup is damaged and isn't being restored";

    const games = [];

    backup.data.games.forEach((game) => {
        let problem = null;

        if (!gameOnDevice(game)) {
            problem =
                getGameProblem(game) ||
                (teamHeldBack(game.teamId) ? teamReason : null);
        }

        if (problem) {
            damaged.push({
                kind: "game",
                label: describeDamagedGame(game, teamLookup),
                reason: problem
            });
        } else {
            games.push(game);
        }
    });

    let liveGame = null;

    if (!isMissing(backup.data.liveGame)) {
        const snapshot = backup.data.liveGame;
        const problem =
            getLiveGameProblem(snapshot) ||
            (teamHeldBack(snapshot.liveGameState.teamId) ? teamReason : null);

        if (problem) {
            damaged.push({
                kind: "liveGame",
                label: describeDamagedGame(
                    snapshot?.liveGameState,
                    teamLookup,
                    "Game in progress"
                ),
                reason: problem
            });
        } else {
            liveGame = snapshot;
        }
    }

    return { teams, games, liveGame, damaged };
}

function deletedKey(kind, id) {
    return `${kind}:${String(id)}`;
}

// Backup items that were deleted on this device (still in Recently Deleted,
// or deleted more than 30 days ago) are not restored, nor are games whose
// team was deleted here, so an older backup can't bring them back unnoticed.
// "anyway": the ones the coach may still choose to restore from the backup,
// because Recently Deleted no longer has them (more than 30 days ago) and
// their team will be on this device. Items still in Recently Deleted are
// restored from there instead (that copy is the newer one).
function sortDeletedOnDevice(sorted, deviceDeleted, currentTeams, currentGames) {
    const deletedHere = new Map();

    deviceDeleted.items.forEach((entry) => {
        if (!getDeletedEntryProblem(entry)) {
            deletedHere.set(deletedKey(entry.kind, entry.id), entry);
        }
    });

    const activeTeamIds = new Set(currentTeams.map((team) => team.id));
    const activeGameIds = new Set(currentGames.map((game) => String(game.id)));
    const isTeamDeleted = (teamId) =>
        !activeTeamIds.has(teamId) && deletedHere.has(deletedKey("team", teamId));
    const isGameDeleted = (gameId) =>
        !activeGameIds.has(String(gameId)) && deletedHere.has(deletedKey("game", gameId));

    const kept = [];
    const teams = sorted.teams.filter((team) => {
        if (!isTeamDeleted(team.id)) {
            return true;
        }

        kept.push({ kind: "team", record: team, entry: deletedHere.get(deletedKey("team", team.id)) });
        return false;
    });

    const games = sorted.games.filter((game) => {
        const ownDeleted = isGameDeleted(game.id);
        const teamDeleted = !activeGameIds.has(String(game.id)) && isTeamDeleted(game.teamId);

        if (!ownDeleted && !teamDeleted) {
            return true;
        }

        kept.push({
            kind: "game",
            record: game,
            entry: ownDeleted ? deletedHere.get(deletedKey("game", game.id)) : null,
            teamEntry: teamDeleted ? deletedHere.get(deletedKey("team", game.teamId)) : null
        });
        return false;
    });

    const anywayTeams = kept.filter((item) => item.kind === "team" && !item.entry.record);
    const willHaveTeam = new Set([
        ...activeTeamIds,
        ...teams.map((team) => team.id),
        ...anywayTeams.map((item) => item.record.id)
    ]);
    const anywayGames = kept.filter(
        (item) =>
            item.kind === "game" &&
            !item.entry?.record &&
            !item.teamEntry?.record &&
            willHaveTeam.has(item.record.teamId)
    );

    return {
        teams,
        games,
        kept,
        anyway: [...anywayTeams, ...anywayGames],
        isTeamDeleted,
        isGameDeleted
    };
}

// The backup's own Recently Deleted entries; damaged ones are held back.
function sortIncomingDeleted(backup, damaged) {
    const incoming = backup.data.deleted;

    if (isMissing(incoming)) {
        return [];
    }

    if (!Array.isArray(incoming)) {
        damaged.push({
            kind: "deleted",
            label: "Recently Deleted (in this backup)",
            reason: "it is not in the expected format"
        });
        return [];
    }

    return incoming.filter((entry) => {
        const problem = getDeletedEntryProblem(entry);

        if (problem) {
            damaged.push({
                kind: "deleted",
                label: `Recently Deleted: ${
                    entry?.kind === "team"
                        ? describeDamagedTeam(entry?.record).replace(/^Team: /, "Team ")
                        : describeDamagedGame(entry?.record, new Map()).replace(/^Game: /, "Game ")
                }`,
                reason: problem
            });
            return false;
        }

        return true;
    });
}

// Merges a backup's Recently Deleted into this device's. Never extends or
// restarts the 30 days: an item keeps the EARLIEST deletion date known, and
// one deleted more than 30 days ago arrives as a marker only. Items that are
// on this device (or are being restored) are left out: restoring never
// deletes anything here.
function mergeDeletedEntries(deviceItems, incomingItems, activeTeamIds, activeGameIds, now = Date.now()) {
    const items = deviceItems.map((entry) => (isPlainObject(entry) ? { ...entry } : entry));
    const index = new Map();

    items.forEach((entry) => {
        if (!getDeletedEntryProblem(entry)) {
            index.set(deletedKey(entry.kind, entry.id), entry);
        }
    });

    let added = 0;

    incomingItems.forEach((entry) => {
        const isActive =
            entry.kind === "team"
                ? activeTeamIds.has(entry.id)
                : activeGameIds.has(String(entry.id)) ||
                  (entry.deletedWithTeam && activeTeamIds.has(entry.deletedWithTeam));

        if (isActive) {
            return;
        }

        const existing = index.get(deletedKey(entry.kind, entry.id));

        if (existing) {
            if (getDeletedTime(entry) < getDeletedTime(existing)) {
                existing.deletedAt = entry.deletedAt;
            }

            return;
        }

        const copy = {
            ...entry,
            record: isDeletedEntryExpired(entry, now) ? null : entry.record ?? null
        };

        items.push(copy);
        index.set(deletedKey(copy.kind, copy.id), copy);

        if (copy.record) {
            added += 1;
        }
    });

    return { items, added };
}

function countNewDeletedEntries(incoming, deviceDeleted, currentTeams, currentGames, teamChanges, gameChanges) {
    if (!incoming.length) {
        return 0;
    }

    return mergeDeletedEntries(
        deviceDeleted.items,
        incoming,
        new Set([...currentTeams, ...teamChanges.add].map((team) => team.id)),
        new Set([...currentGames, ...gameChanges.add].map((game) => String(game.id)))
    ).added;
}

// ---------- Restore planning ----------

function compareRecords(currentList, backupList) {
    const currentById = new Map();

    currentList.forEach((item) => {
        if (!currentById.has(item.id)) {
            currentById.set(item.id, item);
        }
    });

    const seenIds = new Set();
    const changes = {
        add: [],
        same: [],
        conflicts: [],
        duplicatesInFile: 0
    };

    backupList.forEach((item) => {
        if (seenIds.has(item.id)) {
            changes.duplicatesInFile += 1;
            return;
        }

        seenIds.add(item.id);

        const current = currentById.get(item.id);

        if (!current) {
            changes.add.push(item);
        } else if (stableStringify(current) === stableStringify(item)) {
            changes.same.push(item);
        } else {
            changes.conflicts.push({
                id: item.id,
                current,
                backup: item,
                locked: false
            });
        }
    });

    return changes;
}

function analyzeCourt94Backup(backup) {
    const originalRaw = readRawCourt94Storage();
    const currentTeams = readStoredList(STORAGE_KEY);
    const currentGames = readStoredList(GAMES_STORAGE_KEY);

    // Damaged items are left out here, before anything is compared, so they
    // can never be added or replace anything on this device.
    const sorted = sortBackupRecords(backup, currentTeams, currentGames);

    // Items deleted on this device stay deleted (see sortDeletedOnDevice).
    const deviceDeleted = readDeletedStore();
    const onDevice = sortDeletedOnDevice(sorted, deviceDeleted, currentTeams, currentGames);
    const incomingDeleted = sortIncomingDeleted(backup, sorted.damaged);

    const teamChanges = compareRecords(currentTeams, onDevice.teams);
    const gameChanges = compareRecords(currentGames, onDevice.games);

    // The game in progress may be in another Court94 tab or window, so the
    // saved game-in-progress is checked as well as this page's own.
    const storedLiveState = readStoredLiveGameState(originalRaw.liveGame);

    // The team being tracked in a live game can't be replaced mid-game.
    const activeTeamId = liveGameState
        ? liveGameState.teamId
        : storedLiveState
            ? storedLiveState.teamId
            : null;

    teamChanges.conflicts.forEach((conflict) => {
        conflict.locked = conflict.id === activeTeamId;
    });

    // A game keeps one ID from its start to its save (completedGameId), so
    // the backup may hold a finished copy of the game being tracked on this
    // device right now. That copy isn't added (saving this game would then
    // be refused as "already saved") and can't replace anything mid-game.
    // It stays in the backup file: after this game is saved, restoring
    // again offers the two versions to choose from.
    const activeGameId =
        getGameIdOf(liveGameState) || getGameIdOf(storedLiveState);

    const heldBackGames = activeGameId
        ? gameChanges.add.filter((game) => game.id === activeGameId).length
        : 0;

    if (heldBackGames) {
        gameChanges.add = gameChanges.add.filter(
            (game) => game.id !== activeGameId
        );
    }

    gameChanges.conflicts.forEach((conflict) => {
        conflict.locked = Boolean(activeGameId) && conflict.id === activeGameId;
    });

    const knownTeamIds = new Set(
        [...currentTeams, ...teamChanges.add].map((team) => team.id)
    );

    const orphanGames = gameChanges.add.filter(
        (game) => !knownTeamIds.has(game.teamId)
    ).length;

    let liveGame = null;

    if (sorted.liveGame) {
        const state = sorted.liveGame.liveGameState;
        const backupLiveGameId = getGameIdOf(state);
        let blockedReason = null;

        // The same game (same ID) is already a saved game here or in the
        // backup: restoring it would bring a finished game back as
        // unfinished, and it couldn't be saved again.
        const alreadySaved =
            Boolean(backupLiveGameId) &&
            [...currentGames, ...gameChanges.add].some(
                (game) => game.id === backupLiveGameId
            );

        if (liveGameState || storedLiveState) {
            blockedReason =
                "This device already has a game in progress, so the backup's game in progress will not be restored. The game on this device will not be changed.";
        } else if (onDevice.isTeamDeleted(state.teamId)) {
            blockedReason =
                "This game's team was deleted on this device, so the game in progress will not be restored. To get the team back, use Settings → Recently Deleted.";
        } else if (backupLiveGameId && onDevice.isGameDeleted(backupLiveGameId)) {
            blockedReason =
                "This game was finished, saved and later deleted on this device, so its unfinished copy will not be restored.";
        } else if (alreadySaved) {
            blockedReason =
                "This game was already finished and saved, so the backup's unfinished copy will not be restored. The saved game will not be changed.";
        } else if (!knownTeamIds.has(state.teamId)) {
            blockedReason =
                "The team for this game isn't on this device or in the backup, so it can't be restored.";
        }

        const possibleDuplicate = [
            ...currentGames,
            ...gameChanges.add
        ].some((game) => {
            return (
                game.teamId === state.teamId &&
                game.opponent === state.opponent &&
                game.gameDate === state.gameDate
            );
        });

        liveGame = {
            snapshot: sorted.liveGame,
            blockedReason,
            possibleDuplicate
        };
    }

    return {
        backup,
        originalRaw,
        currentTeams,
        currentGames,
        restorableTeams: sorted.teams,
        damaged: sorted.damaged,
        deviceDeleted,
        keptDeleted: onDevice.kept,
        restorableDeleted: onDevice.anyway,
        incomingDeleted,
        incomingDeletedNew: countNewDeletedEntries(
            incomingDeleted,
            deviceDeleted,
            currentTeams,
            currentGames,
            teamChanges,
            gameChanges
        ),
        teamChanges,
        gameChanges,
        orphanGames,
        heldBackGames,
        liveGame
    };
}

// A game's permanent ID: completedGameId on a game in progress (set when it
// starts, or at the summary on older versions). Null when it has none yet.
function getGameIdOf(state) {
    return isPlainObject(state) && isNonEmptyString(state.completedGameId)
        ? state.completedGameId
        : null;
}

// The game in progress as saved on this device (it may belong to another
// tab or window), or null when there is none or it can't be read.
function readStoredLiveGameState(raw) {
    try {
        const snapshot = raw ? JSON.parse(raw) : null;

        return isPlainObject(snapshot) && isPlainObject(snapshot.liveGameState)
            ? snapshot.liveGameState
            : null;
    } catch (error) {
        return null;
    }
}

function planHasChanges(plan) {
    return Boolean(
        plan.teamChanges.add.length ||
        plan.gameChanges.add.length ||
        plan.teamChanges.conflicts.length ||
        plan.gameChanges.conflicts.length ||
        (plan.liveGame && !plan.liveGame.blockedReason) ||
        plan.restorableDeleted?.length ||
        plan.incomingDeletedNew
    );
}

// ---------- Restore ----------

function applyCourt94Restore(plan, choices = {}) {
    const useBackupTeamIds = new Set(choices.useBackupTeamIds || []);
    const useBackupGameIds = new Set(choices.useBackupGameIds || []);

    const currentRaw = readRawCourt94Storage();

    if (
        currentRaw.teams !== plan.originalRaw.teams ||
        currentRaw.games !== plan.originalRaw.games ||
        currentRaw.liveGame !== plan.originalRaw.liveGame ||
        currentRaw.deleted !== plan.originalRaw.deleted
    ) {
        throw new BackupFileError(
            "Court94 data on this device changed after the backup was reviewed. Nothing was restored. Please choose the backup file again."
        );
    }

    const restoreLiveGame = Boolean(
        choices.restoreLiveGame &&
        plan.liveGame &&
        !plan.liveGame.blockedReason &&
        !liveGameState
    );

    const activeTeamId = liveGameState ? liveGameState.teamId : null;

    const teamsToReplace = new Map(
        plan.teamChanges.conflicts
            .filter((conflict) => {
                return (
                    !conflict.locked &&
                    conflict.id !== activeTeamId &&
                    useBackupTeamIds.has(conflict.id)
                );
            })
            .map((conflict) => [conflict.id, conflict.backup])
    );

    const gamesToReplace = new Map(
        plan.gameChanges.conflicts
            .filter((conflict) => !conflict.locked && useBackupGameIds.has(conflict.id))
            .map((conflict) => [conflict.id, conflict.backup])
    );

    // Deleted on this device more than 30 days ago: restored from the backup
    // only when the coach ticked the box for it.
    const anyway = choices.restoreDeletedAnyway ? plan.restorableDeleted || [] : [];
    const anywayTeams = anyway.filter((item) => item.kind === "team").map((item) => item.record);
    const anywayGames = anyway.filter((item) => item.kind === "game").map((item) => item.record);

    const mergedTeams = [
        ...plan.currentTeams.map(
            (team) => teamsToReplace.get(team.id) || team
        ),
        ...plan.teamChanges.add,
        ...anywayTeams
    ];

    const mergedGames = [
        ...plan.currentGames.map(
            (game) => gamesToReplace.get(game.id) || game
        ),
        ...plan.gameChanges.add,
        ...anywayGames
    ];

    // Recently Deleted: the backup's entries merged in, and the markers of
    // anything restored anyway removed (it is on this device again).
    const anywayKeys = new Set(anyway.map((item) => deletedKey(item.kind, item.record.id)));
    const mergedDeleted = mergeDeletedEntries(
        (plan.deviceDeleted?.items || []).filter(
            (entry) => !(isPlainObject(entry) && anywayKeys.has(deletedKey(entry.kind, entry.id)))
        ),
        plan.incomingDeleted || [],
        new Set(mergedTeams.map((team) => team.id)),
        new Set(mergedGames.map((game) => String(game.id)))
    );
    const deletedText = deletedStoreText({
        lastSeenAt: plan.deviceDeleted?.lastSeenAt || null,
        items: mergedDeleted.items
    });

    const writes = [
        [STORAGE_KEY, JSON.stringify(mergedTeams)],
        [GAMES_STORAGE_KEY, JSON.stringify(mergedGames)]
    ];

    if (deletedText !== currentRaw.deleted) {
        writes.push([DELETED_STORAGE_KEY, deletedText]);
    }

    if (restoreLiveGame) {
        writes.push([
            LIVE_GAME_STORAGE_KEY,
            JSON.stringify(plan.liveGame.snapshot)
        ]);
    }

    // Extra on-device safety copy (in addition to the downloaded file).
    let safetyCopySaved = false;

    try {
        localStorage.setItem(
            PRE_RESTORE_STORAGE_KEY,
            JSON.stringify({
                savedAt: new Date().toISOString(),
                teams: currentRaw.teams,
                games: currentRaw.games,
                liveGame: currentRaw.liveGame,
                deleted: currentRaw.deleted
            })
        );
        safetyCopySaved = true;
    } catch (error) {
        console.warn(
            "Court94 could not store the on-device safety copy:",
            error
        );
    }

    try {
        writes.forEach(([storageKey, value]) => {
            writeRawStorageValue(storageKey, value);
        });

        writes.forEach(([storageKey, value]) => {
            if (localStorage.getItem(storageKey) !== value) {
                throw new Error(`Verification failed for ${storageKey}`);
            }
        });
    } catch (error) {
        console.error("Court94 restore failed:", error);
        restoreRawCourt94Storage(currentRaw);

        throw new BackupFileError(
            "Court94 couldn't finish saving the restore, so your original data was put back. Nothing was changed."
        );
    }

    // The restored games and game in progress are the newest saves now
    // (safetycopy.js), so an older safety copy can never replace them.
    if (typeof copyGameSave === "function") {
        copyGameSave();
    }

    // The restored game in progress is this page's own save (script.js), not
    // a change made in another tab.
    lastSavedRecoveryText = localStorage.getItem(LIVE_GAME_STORAGE_KEY);

    // Storage is now correct. Reload the tracker's in-memory copies from it
    // so later saves can't write stale data over the restore.
    teams = loadTeams();
    savedGames = loadGames();

    if (restoreLiveGame) {
        const snapshot = JSON.parse(
            localStorage.getItem(LIVE_GAME_STORAGE_KEY)
        );

        liveGameState = snapshot.liveGameState;
        liveActionHistory = snapshot.liveActionHistory || [];
        selectedLivePlayerId = snapshot.selectedLivePlayerId || null;
        selectedTeamId =
            snapshot.selectedTeamId || snapshot.liveGameState.teamId;
        currentGameSetup = snapshot.currentGameSetup || null;
        pendingSubOutPlayerIds = [];
        pendingSubInPlayerIds = [];
    }

    try {
        updateAppTeamBadge();
        renderTeams();
    } catch (error) {
        console.error("Court94 could not refresh the screen:", error);
    }

    return {
        addedTeams: plan.teamChanges.add.length,
        addedGames: plan.gameChanges.add.length,
        replacedTeams: teamsToReplace.size,
        replacedGames: gamesToReplace.size,
        keptTeams:
            plan.teamChanges.conflicts.length - teamsToReplace.size,
        keptGames:
            plan.gameChanges.conflicts.length - gamesToReplace.size,
        skippedTeams: plan.teamChanges.same.length,
        skippedGames: plan.gameChanges.same.length,
        liveGameRestored: restoreLiveGame,
        damaged: plan.damaged,
        keptDeleted: (plan.keptDeleted || []).length - anyway.length,
        restoredDeleted: anyway.length,
        addedToRecentlyDeleted: mergedDeleted.added,
        safetyCopySaved
    };
}

function openRestoredLiveGame() {
    if (!liveGameState || !getSelectedTeam()) {
        return;
    }

    renderLiveGame();
    showScreen("liveGame");
}

// ---------- Recently Deleted ----------
//
// Deleting a team or a completed game MOVES it from court94Teams /
// court94Games into court94Deleted. Every screen, report and the Live Tracker
// keep reading the same two lists as before, so a deleted item can't appear
// anywhere by mistake, and older Court94 versions (which don't know this key)
// simply don't see deleted items.
//
// court94Deleted = { version: 1, lastSeenAt, items: [entry] }
// entry = { kind: "team" | "game", id, deletedAt, record, groupId, deletedWithTeam }
//   record          the item exactly as it was (null once the 30 days are over)
//   groupId         one ID per Delete tap: a team and the games deleted with it
//   deletedWithTeam the team's ID for games deleted together with their team
//                   (null for a game deleted on its own)
// After 30 days the full copy is removed but the entry stays as a small
// marker, so an older backup can never bring the item back unnoticed.
// IDs never change: an item is restored with the same team or game ID.
//
// Every change is written in a safe order and checked; if anything fails,
// everything is put back. An item found both in a list and in Recently
// Deleted (a crash between two writes) stays in the list: nothing is lost.

const DELETED_STORAGE_KEY = "court94Deleted";
const RECENTLY_DELETED_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const RECENTLY_DELETED_MS = RECENTLY_DELETED_DAYS * DAY_MS;
// The 30 days are counted on this device's clock from the moment of deleting.
// When Court94 hasn't run for this long (a long break, or the clock jumped
// ahead), nothing is removed on that opening; it can be on a later one.
const DELETED_CLOCK_GAP_MS = 7 * DAY_MS;

function getDeletedTime(entry) {
    const time = Date.parse(entry?.deletedAt);

    return Number.isFinite(time) ? time : null;
}

// Expired: more than 30 days since it was deleted, by this device's clock.
// A deletion time in the future (the clock was turned back) never expires
// early; it simply stays a little longer.
function isDeletedEntryExpired(entry, now = Date.now()) {
    const time = getDeletedTime(entry);

    return time !== null && now - time >= RECENTLY_DELETED_MS;
}

function getDeletedDaysLeft(entry, now = Date.now()) {
    const time = getDeletedTime(entry);

    if (time === null) {
        return RECENTLY_DELETED_DAYS;
    }

    return Math.min(
        RECENTLY_DELETED_DAYS,
        Math.max(1, Math.ceil((time + RECENTLY_DELETED_MS - now) / DAY_MS))
    );
}

function getDeletedEntryProblem(entry) {
    if (!isPlainObject(entry)) {
        return "it is not in the expected format";
    }

    if (entry.kind !== "team" && entry.kind !== "game") {
        return "it is not a team or a game";
    }

    if (!isNonEmptyString(entry.id) || isReservedKey(entry.id)) {
        return "it is missing its ID";
    }

    if (getDeletedTime(entry) === null) {
        return "its deletion date isn't valid";
    }

    if (
        !isOptionalText(entry.groupId) ||
        !isOptionalText(entry.deletedWithTeam)
    ) {
        return "it is not in the expected format";
    }

    if (isMissing(entry.record)) {
        return null;
    }

    if (!isPlainObject(entry.record) || entry.record.id !== entry.id) {
        return "its saved copy doesn't match it";
    }

    return entry.kind === "team"
        ? getTeamProblem(entry.record)
        : getGameProblem(entry.record);
}

// The Recently Deleted list on this device. Throws when it is there but
// can't be read, so nothing is ever written over it.
function readDeletedStore() {
    const raw = localStorage.getItem(DELETED_STORAGE_KEY);

    if (raw === null) {
        return { version: 1, lastSeenAt: null, items: [] };
    }

    const store = JSON.parse(raw);

    if (!isPlainObject(store) || !Array.isArray(store.items)) {
        throw new Error("Recently Deleted can't be read.");
    }

    return {
        version: 1,
        lastSeenAt: typeof store.lastSeenAt === "string" ? store.lastSeenAt : null,
        items: store.items
    };
}

function deletedStoreText(store) {
    return store.items.length || store.lastSeenAt
        ? JSON.stringify({
              version: 1,
              lastSeenAt: store.lastSeenAt,
              items: store.items
          })
        : null;
}

// position: where the item was in its list, so a restore puts it back in the
// same place (some report sections list games in saved order).
function makeDeletedEntry(kind, record, groupId, deletedWithTeam, deletedAt, position) {
    return {
        kind,
        id: record.id,
        deletedAt,
        record,
        groupId,
        deletedWithTeam,
        position
    };
}

// Puts restored items back where they were. Games are saved in the order they
// were finished, so a game goes back before the first game finished after it;
// otherwise (teams, or games without a finish time) at its old position, or
// at the end.
function insertAtPositions(list, entries) {
    const result = [...list];
    const finishedAt = (item) =>
        isPlainObject(item) && typeof item.completedAt === "string" ? item.completedAt : null;

    entries
        .slice()
        .sort((a, b) => (Number.isInteger(a.position) ? a.position : Infinity) - (Number.isInteger(b.position) ? b.position : Infinity))
        .forEach((entry) => {
            const time = entry.kind === "game" ? finishedAt(entry.record) : null;
            let at = -1;

            if (time) {
                at = result.findIndex((item) => {
                    const other = finishedAt(item);
                    return other !== null && other > time;
                });
            }

            if (at < 0) {
                at = time
                    ? result.length
                    : Number.isInteger(entry.position) && entry.position >= 0
                        ? Math.min(entry.position, result.length)
                        : result.length;
            }

            result.splice(at, 0, entry.record);
        });

    return result;
}

function readStorageText(storageKey) {
    return localStorage.getItem(storageKey);
}

// Writes several values in order, reading each back. If any write fails,
// every value is put back as it was and false is returned.
function writeStorageChanges(changes) {
    const previous = changes.map(([storageKey]) => [
        storageKey,
        readStorageText(storageKey)
    ]);

    try {
        changes.forEach(([storageKey, text]) => {
            if (text === null) {
                localStorage.removeItem(storageKey);

                if (localStorage.getItem(storageKey) !== null) {
                    throw new Error(`Couldn't remove ${storageKey}`);
                }
            } else if (!writeStorageVerified(storageKey, text)) {
                throw new Error(`Couldn't save ${storageKey}`);
            }
        });

        return true;
    } catch (error) {
        console.error("Court94 couldn't save the change:", error);

        previous
            .slice()
            .reverse()
            .forEach(([storageKey, text]) => {
                try {
                    writeRawStorageValue(storageKey, text);
                } catch (putBackError) {
                    console.error(`Court94 couldn't put back ${storageKey}:`, putBackError);
                }
            });

        return false;
    }
}

// The game-save safety copy (safetycopy.js) keeps the games list together
// with Recently Deleted, so a copy put back after a crash has both or neither.
function copyDeletedChange() {
    if (typeof copyGameSave === "function") {
        copyGameSave();
    }
}

function reloadTrackerLists() {
    teams = loadTeams();
    savedGames = loadGames();
}

function getGameInProgressTeamId() {
    if (liveGameState) {
        return liveGameState.teamId;
    }

    try {
        return readStoredLiveGameState(localStorage.getItem(LIVE_GAME_STORAGE_KEY))?.teamId || null;
    } catch (error) {
        return null;
    }
}

function getGameInProgressId() {
    try {
        return (
            getGameIdOf(liveGameState) ||
            getGameIdOf(readStoredLiveGameState(localStorage.getItem(LIVE_GAME_STORAGE_KEY)))
        );
    } catch (error) {
        return getGameIdOf(liveGameState);
    }
}

function getDeleteFailedMessage(name) {
    return (
        `Court94 couldn't delete ${name}, so it is still here and nothing was changed.\n\n` +
        "This iPad's storage may be full. Go to Settings to check storage and download a backup."
    );
}

// Delete Team (Teams list). The team and all its games go to Recently Deleted
// together and come back together. Not allowed while the team has a game in
// progress. Returns true when the team was deleted.
function deleteTeamToRecentlyDeleted(teamId) {
    let currentTeams;
    let currentGames;
    let store;

    try {
        currentTeams = readStoredList(STORAGE_KEY);
        currentGames = readStoredList(GAMES_STORAGE_KEY);
        store = readDeletedStore();
    } catch (error) {
        console.error("Court94 couldn't read the saved data:", error);
        alert("Court94 couldn't read the saved data on this device, so nothing was deleted.");
        return false;
    }

    const team = currentTeams.find((savedTeam) => savedTeam.id === teamId);

    if (!team) {
        return false;
    }

    const teamName = getSafeBackupText(team.teamName) || "this team";

    if (getGameInProgressTeamId() === teamId) {
        alert(
            `${teamName} has a game in progress.\n\n` +
            "Finish and save it, or delete it, before deleting the team."
        );
        return false;
    }

    const teamGames = currentGames.filter((game) => game.teamId === teamId);

    const confirmed = confirm(
        teamGames.length
            ? `Delete ${teamName} and its ${countLabel(teamGames.length, "game")}?\n\n` +
              `You can restore them from Settings → Recently Deleted for ${RECENTLY_DELETED_DAYS} days.`
            : `Delete ${teamName}?\n\n` +
              `You can restore it from Settings → Recently Deleted for ${RECENTLY_DELETED_DAYS} days.`
    );

    if (!confirmed) {
        return false;
    }

    const deletedAt = new Date().toISOString();
    const groupId = crypto.randomUUID();

    store.items = [
        ...store.items,
        makeDeletedEntry("team", team, groupId, null, deletedAt, currentTeams.indexOf(team)),
        ...teamGames.map((game) =>
            makeDeletedEntry("game", game, groupId, teamId, deletedAt, currentGames.indexOf(game))
        )
    ];

    // Recently Deleted first, then the lists: a crash in between leaves the
    // items in both places, and the list copy wins (nothing lost).
    const saved = writeStorageChanges([
        [DELETED_STORAGE_KEY, deletedStoreText(store)],
        [GAMES_STORAGE_KEY, JSON.stringify(currentGames.filter((game) => game.teamId !== teamId))],
        [STORAGE_KEY, JSON.stringify(currentTeams.filter((savedTeam) => savedTeam.id !== teamId))]
    ]);

    reloadTrackerLists();

    if (!saved) {
        alert(getDeleteFailedMessage(teamName));
        return false;
    }

    copyDeletedChange();
    return true;
}

// Delete Game (bottom of a saved game's summary). Returns true when deleted.
function deleteGameToRecentlyDeleted(gameId) {
    let currentGames;
    let currentTeams;
    let store;

    try {
        currentGames = readStoredList(GAMES_STORAGE_KEY);
        currentTeams = readStoredList(STORAGE_KEY);
        store = readDeletedStore();
    } catch (error) {
        console.error("Court94 couldn't read the saved data:", error);
        alert("Court94 couldn't read the saved data on this device, so nothing was deleted.");
        return false;
    }

    const game = currentGames.find((savedGame) => String(savedGame.id) === String(gameId));

    if (!game) {
        return false;
    }

    const team = currentTeams.find((savedTeam) => savedTeam.id === game.teamId);
    const name = `${getSafeBackupText(team?.teamName) || "Team"} vs ${
        getSafeBackupText(game.opponent) || "Opponent"
    }${game.gameDate ? ` (${getSafeBackupText(game.gameDate)})` : ""}`;

    const confirmed = confirm(
        `Delete the game ${name}?\n\n` +
        "It will be removed from season reports. " +
        `You can restore it from Settings → Recently Deleted for ${RECENTLY_DELETED_DAYS} days.`
    );

    if (!confirmed) {
        return false;
    }

    store.items = [
        ...store.items,
        makeDeletedEntry("game", game, crypto.randomUUID(), null, new Date().toISOString(), currentGames.indexOf(game))
    ];

    const saved = writeStorageChanges([
        [DELETED_STORAGE_KEY, deletedStoreText(store)],
        [GAMES_STORAGE_KEY, JSON.stringify(currentGames.filter((savedGame) => savedGame !== game))]
    ]);

    reloadTrackerLists();

    if (!saved) {
        alert(getDeleteFailedMessage(`the game ${name}`));
        return false;
    }

    copyDeletedChange();
    return true;
}

// Why an item in Recently Deleted can't be restored right now, or null.
function getRestoreDeletedBlock(entry, store, currentTeams, currentGames) {
    if (!entry.record) {
        return "No longer available";
    }

    if (entry.kind === "team") {
        if (currentTeams.some((team) => team.id === entry.id)) {
            return "This team is already on this device";
        }

        return null;
    }

    if (currentGames.some((game) => String(game.id) === String(entry.id))) {
        return "This game is already on this device";
    }

    if (getGameInProgressId() === entry.id) {
        return "This is the game in progress";
    }

    if (!currentTeams.some((team) => team.id === entry.record.teamId)) {
        return store.items.some(
            (item) => item.kind === "team" && item.id === entry.record.teamId && item.record
        )
            ? "Restore its team first"
            : "Its team is no longer on this device";
    }

    return null;
}

// Restores one item from Recently Deleted with its original ID. A team comes
// back with the games deleted together with it (not games that had been
// deleted on their own before). Returns a message for the coach.
function restoreFromRecentlyDeleted(kind, id) {
    let currentTeams;
    let currentGames;
    let store;

    try {
        currentTeams = readStoredList(STORAGE_KEY);
        currentGames = readStoredList(GAMES_STORAGE_KEY);
        store = readDeletedStore();
    } catch (error) {
        console.error("Court94 couldn't read the saved data:", error);
        return "Court94 couldn't read the saved data on this device, so nothing was restored.";
    }

    const entry = store.items.find(
        (item) => item.kind === kind && item.id === id && item.record
    );

    if (!entry) {
        return "This item is no longer in Recently Deleted.";
    }

    const block = getRestoreDeletedBlock(entry, store, currentTeams, currentGames);

    if (block) {
        return `${block}, so it wasn't restored.`;
    }

    const groupGames =
        kind === "team"
            ? store.items.filter(
                  (item) =>
                      item.kind === "game" &&
                      item.groupId === entry.groupId &&
                      item.deletedWithTeam === entry.id &&
                      item.record &&
                      !currentGames.some((game) => String(game.id) === String(item.id))
              )
            : [];

    const leaving = new Set([entry, ...groupGames]);
    const restoredGames = kind === "game" ? [entry] : groupGames;

    store.items = store.items.filter((item) => !leaving.has(item));

    // The lists first, then Recently Deleted: a crash in between leaves the
    // items in both places, and the list copy wins.
    const changes = [];

    if (restoredGames.length) {
        changes.push([GAMES_STORAGE_KEY, JSON.stringify(insertAtPositions(currentGames, restoredGames))]);
    }

    if (kind === "team") {
        changes.push([STORAGE_KEY, JSON.stringify(insertAtPositions(currentTeams, [entry]))]);
    }

    changes.push([DELETED_STORAGE_KEY, deletedStoreText(store)]);

    const saved = writeStorageChanges(changes);

    reloadTrackerLists();

    if (!saved) {
        return "Court94 couldn't finish restoring, so nothing was changed. This iPad's storage may be full.";
    }

    copyDeletedChange();

    try {
        updateAppTeamBadge();
        renderTeams();
    } catch (error) {
        console.error("Court94 could not refresh the screen:", error);
    }

    return kind === "team"
        ? `Restored ${describeDeletedEntry(entry)}${groupGames.length ? ` and ${countLabel(groupGames.length, "game")}` : ""}.`
        : `Restored ${describeDeletedEntry(entry, new Map(currentTeams.map((team) => [team.id, team])))}.`;
}

function describeDeletedEntry(entry, teamLookup = new Map()) {
    if (entry.kind === "team") {
        return describeDamagedTeam(entry.record || { teamName: "" }).replace(/^Team: /, "");
    }

    return describeDamagedGame(entry.record || {}, teamLookup).replace(/^Game: /, "");
}

// As Court94 opens: settles anything a crash left half-done, and removes the
// full copies of items deleted more than 30 days ago (their markers stay).
// Never asks or shows anything; never called during a tap.
function tidyRecentlyDeleted(now = Date.now()) {
    let store;
    let currentTeams;
    let currentGames;

    try {
        if (localStorage.getItem(DELETED_STORAGE_KEY) === null) {
            return false;
        }

        store = readDeletedStore();
        currentTeams = readStoredList(STORAGE_KEY);
        currentGames = readStoredList(GAMES_STORAGE_KEY);
    } catch (error) {
        console.error("Court94 couldn't check Recently Deleted:", error);
        return false;
    }

    const activeTeamIds = new Set(currentTeams.map((team) => team.id));
    const activeGameIds = new Set(currentGames.map((game) => String(game.id)));
    const returningGames = [];

    // Unreadable entries are kept exactly as they are (never deleted).
    const items = store.items.filter((item) => {
        if (getDeletedEntryProblem(item)) {
            return true;
        }

        if (item.kind === "team") {
            return !activeTeamIds.has(item.id);
        }

        if (activeGameIds.has(String(item.id))) {
            return false;
        }

        // A team that is on this device keeps the games deleted with it
        // (a crash in the middle of deleting or restoring the team).
        if (item.deletedWithTeam && activeTeamIds.has(item.deletedWithTeam)) {
            if (item.record) {
                returningGames.push(item);
                activeGameIds.add(String(item.id));
            }

            return false;
        }

        return true;
    });

    const lastSeen = Date.parse(store.lastSeenAt);
    const clockSteady =
        Number.isFinite(lastSeen) && now >= lastSeen - DAY_MS && now - lastSeen <= DELETED_CLOCK_GAP_MS;

    if (clockSteady) {
        items.forEach((item) => {
            if (item.record && !getDeletedEntryProblem(item) && isDeletedEntryExpired(item, now)) {
                item.record = null;
            }
        });
    }

    const before = localStorage.getItem(DELETED_STORAGE_KEY);
    const changes = [];

    if (returningGames.length) {
        changes.push([GAMES_STORAGE_KEY, JSON.stringify(insertAtPositions(currentGames, returningGames))]);
    }

    const after = deletedStoreText({
        lastSeenAt: new Date(Math.max(now, Number.isFinite(lastSeen) ? lastSeen : 0)).toISOString(),
        items
    });

    if (after !== before) {
        changes.push([DELETED_STORAGE_KEY, after]);
    }

    if (!changes.length || !writeStorageChanges(changes)) {
        return false;
    }

    if (returningGames.length) {
        reloadTrackerLists();
    }

    return returningGames.length > 0;
}

function renderRecentlyDeleted(message = "") {
    const list = document.getElementById("recentlyDeletedList");
    const status = document.getElementById("recentlyDeletedStatus");

    if (!list) {
        return;
    }

    if (status) {
        status.textContent = message;
    }

    let store;
    let currentTeams;
    let currentGames;

    try {
        store = readDeletedStore();
        currentTeams = readStoredList(STORAGE_KEY);
        currentGames = readStoredList(GAMES_STORAGE_KEY);
    } catch (error) {
        list.innerHTML = `<p class="restoreError">Recently Deleted couldn't be read on this device. Nothing in it was changed.</p>`;
        return;
    }

    const now = Date.now();
    const teamLookup = new Map();

    [...currentTeams, ...store.items.filter((item) => item.kind === "team" && item.record).map((item) => item.record)]
        .forEach((team) => {
            if (isPlainObject(team) && !teamLookup.has(team.id)) {
                teamLookup.set(team.id, team);
            }
        });

    // Teams, and games deleted on their own; games deleted with their team
    // are part of the team's row. Newest first.
    const rows = store.items
        .filter(
            (item) =>
                !getDeletedEntryProblem(item) &&
                item.record &&
                !isDeletedEntryExpired(item, now) &&
                !(item.kind === "game" && item.deletedWithTeam)
        )
        .sort((a, b) => getDeletedTime(b) - getDeletedTime(a));

    if (!rows.length) {
        list.innerHTML = `<p class="formNote">Nothing has been deleted in the last ${RECENTLY_DELETED_DAYS} days.</p>`;
        return;
    }

    list.innerHTML = rows
        .map((item) => {
            const block = getRestoreDeletedBlock(item, store, currentTeams, currentGames);
            const games =
                item.kind === "team"
                    ? store.items.filter(
                          (other) =>
                              other.kind === "game" &&
                              other.groupId === item.groupId &&
                              other.deletedWithTeam === item.id &&
                              other.record
                      ).length
                    : 0;
            const deletedOn = new Date(getDeletedTime(item)).toLocaleDateString();
            const daysLeft = getDeletedDaysLeft(item, now);

            return `
                <div class="deletedRow">
                    <div>
                        <strong>${escapeBackupHtml(item.kind === "team" ? "Team" : "Game")}: ${escapeBackupHtml(describeDeletedEntry(item, teamLookup))}</strong>
                        <small>${escapeBackupHtml(
                            [
                                item.kind === "team" ? countLabel(games, "game") : "",
                                `Deleted ${deletedOn}`,
                                `${countLabel(daysLeft, "day")} left`
                            ]
                                .filter(Boolean)
                                .join(" · ")
                        )}</small>
                        ${block ? `<small class="deletedBlock">${escapeBackupHtml(block)}</small>` : ""}
                    </div>
                    <button
                        class="secondaryButton"
                        type="button"
                        data-restore-deleted-kind="${escapeBackupHtml(item.kind)}"
                        data-restore-deleted-id="${escapeBackupHtml(item.id)}"
                        ${block ? "disabled" : ""}
                    >
                        Restore
                    </button>
                </div>
            `;
        })
        .join("");
}

// The Delete Game button at the bottom of a saved game's summary (shown only
// for a saved game, never while a game is being finished).
function showDeleteSavedGameButton(gameId) {
    const block = document.getElementById("deleteSavedGameBlock");
    const button = document.getElementById("deleteSavedGameButton");

    if (!block || !button) {
        return;
    }

    block.hidden = !gameId;
    button.dataset.gameId = gameId || "";
}

function connectRecentlyDeleted() {
    const list = document.getElementById("recentlyDeletedList");
    const deleteGameButton = document.getElementById("deleteSavedGameButton");

    list?.addEventListener("click", (event) => {
        const button = event.target.closest("[data-restore-deleted-id]");

        if (!button || button.disabled) {
            return;
        }

        const message = restoreFromRecentlyDeleted(
            button.dataset.restoreDeletedKind,
            button.dataset.restoreDeletedId
        );

        renderRecentlyDeleted(message);

        if (typeof refreshStorageSettings === "function") {
            refreshStorageSettings();
        }
    });

    deleteGameButton?.addEventListener("click", () => {
        const gameId = deleteGameButton.dataset.gameId;

        if (!gameId || !deleteGameToRecentlyDeleted(gameId)) {
            return;
        }

        showDeleteSavedGameButton(null);

        try {
            if (savedSummaryOrigin === "reports") {
                closeSavedGameSummary();
                renderTeamReport();
            } else {
                viewingSavedGame = false;
                const team = getSelectedTeam();

                if (team) {
                    openTeamDetails(team.id);
                } else {
                    showScreen("teams");
                    renderTeams();
                }
            }
        } catch (error) {
            console.error("Court94 could not refresh the screen:", error);
        }
    });

    document.getElementById("settingsBtn")?.addEventListener("click", () => {
        renderRecentlyDeleted();
    });
}

try {
    if (tidyRecentlyDeleted()) {
        renderTeams();
    }
} catch (error) {
    console.error("Court94 couldn't tidy Recently Deleted:", error);
}

connectRecentlyDeleted();

// ---------- Screen ----------

function getRestorePanel() {
    return document.getElementById("restorePanel");
}

function closeRestorePanel() {
    const panel = getRestorePanel();

    pendingRestorePlan = null;
    restoreSafetyBackupSaved = false;

    if (panel) {
        panel.innerHTML = "";
        panel.hidden = true;
    }
}

function showRestoreMessage(message) {
    const panel = getRestorePanel();

    pendingRestorePlan = null;
    restoreSafetyBackupSaved = false;

    panel.innerHTML = `
        <h3>Restore from Backup</h3>
        <p class="restoreError">${escapeBackupHtml(message)}</p>
        <div class="formActions">
            <button class="cancelButton" type="button" data-restore-action="close">
                Close
            </button>
        </div>
    `;
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderConflictRows(conflicts, kind, teamLookup) {
    return conflicts
        .map((conflict) => {
            const name =
                kind === "team"
                    ? describeBackupTeam(conflict.current)
                    : describeBackupGame(conflict.current, teamLookup);

            const detail =
                kind === "team"
                    ? `On this device: ${countLabel(
                          conflict.current.roster.length,
                          "player"
                      )} · In backup: ${countLabel(
                          conflict.backup.roster.length,
                          "player"
                      )}`
                    : `On this device: ${conflict.current.teamScore ?? "—"}-${
                          conflict.current.opponentScore ?? "—"
                      } · In backup: ${conflict.backup.teamScore ?? "—"}-${
                          conflict.backup.opponentScore ?? "—"
                      }`;

            const groupName = `restoreConflict-${kind}-${conflict.id}`;
            const dataAttribute =
                kind === "team"
                    ? "data-use-backup-team"
                    : "data-use-backup-game";

            return `
                <div class="restoreConflict">
                    <strong>${escapeBackupHtml(name)}</strong>
                    <small>${escapeBackupHtml(detail)}</small>

                    <label>
                        <input type="radio" name="${escapeBackupHtml(groupName)}" value="keep" checked>
                        <span>Keep current version</span>
                    </label>

                    <label>
                        <input
                            type="radio"
                            name="${escapeBackupHtml(groupName)}"
                            value="backup"
                            ${dataAttribute}="${escapeBackupHtml(conflict.id)}"
                            ${conflict.locked ? "disabled" : ""}
                        >
                        <span>Use backup version</span>
                    </label>

                    ${
                        conflict.locked
                            ? kind === "team"
                                ? `<p class="restoreWarning">This team is being used in the game in progress, so it can't be replaced right now.</p>`
                                : `<p class="restoreWarning">This is the game in progress on this device, so it can't be replaced right now.</p>`
                            : ""
                    }
                </div>
            `;
        })
        .join("");
}

// The damaged items held back from a restore, with the reasons.
function renderDamagedItems(damaged) {
    const shown = damaged.slice(0, 25);
    const more = damaged.length - shown.length;

    return `
        <ul class="restoreList">
            ${shown
                .map(
                    (item) =>
                        `<li><strong>${escapeBackupHtml(item.label)}</strong>: ${escapeBackupHtml(item.reason)}.</li>`
                )
                .join("")}
            ${more > 0 ? `<li>…and ${escapeBackupHtml(countLabel(more, "more item"))}.</li>` : ""}
        </ul>
    `;
}

function renderDamagedSection(damaged) {
    if (!damaged.length) {
        return "";
    }

    return `
        <h4>Can't be restored (damaged)</h4>
        <p class="restoreWarning">
            ${escapeBackupHtml(countLabel(damaged.length, "item"))} in this backup ${damaged.length === 1 ? "is" : "are"} damaged, so ${damaged.length === 1 ? "it" : "they"} will not be restored.
            ${damaged.length === 1 ? "It" : "They"} can't add to or replace anything on this device. The backup file itself is not changed.
        </p>
        ${renderDamagedItems(damaged)}
    `;
}

// Backup items that were deleted on this device: they stay deleted. Only
// those no longer in Recently Deleted can be restored from the backup, and
// only by ticking the box.
function renderKeptDeletedSection(plan, teamLookup) {
    const kept = plan.keptDeleted || [];

    if (!kept.length) {
        return "";
    }

    // Names of teams deleted here (from Recently Deleted or the backup).
    teamLookup = new Map(teamLookup);
    kept.forEach((item) => {
        const team = item.kind === "team" ? item.record : item.teamEntry?.record;

        if (isPlainObject(team) && !teamLookup.has(team.id)) {
            teamLookup.set(team.id, team);
        }
    });
    (plan.backup.data.teams || []).forEach((team) => {
        if (isPlainObject(team) && typeof team.id === "string" && !teamLookup.has(team.id)) {
            teamLookup.set(team.id, team);
        }
    });

    const anyway = plan.restorableDeleted || [];
    const inRecentlyDeleted = kept.some(
        (item) => item.entry?.record || item.teamEntry?.record
    );
    const shown = kept.slice(0, 25);

    return `
        <h4>Deleted on this device</h4>
        <p class="formNote restoreNote">
            ${escapeBackupHtml(countLabel(kept.length, "item"))} in this backup ${kept.length === 1 ? "was" : "were"} deleted on this device, so ${kept.length === 1 ? "it stays" : "they stay"} deleted.
            ${inRecentlyDeleted ? "To get one back, use Settings → Recently Deleted." : ""}
        </p>
        <ul class="restoreList">
            ${shown
                .map(
                    (item) =>
                        `<li>${escapeBackupHtml(
                            item.kind === "team"
                                ? describeDamagedTeam(item.record)
                                : describeDamagedGame(item.record, teamLookup)
                        )}</li>`
                )
                .join("")}
            ${kept.length > shown.length ? `<li>…and ${escapeBackupHtml(countLabel(kept.length - shown.length, "more item"))}.</li>` : ""}
        </ul>
        ${
            anyway.length
                ? `
                    <label class="restoreCheckbox">
                        <input type="checkbox" id="restoreDeletedAnywayCheckbox">
                        <span>Restore ${escapeBackupHtml(countLabel(anyway.length, "of these items", "of these items"))} from this backup anyway (deleted more than ${RECENTLY_DELETED_DAYS} days ago)</span>
                    </label>
                `
                : ""
        }
    `;
}

function renderRestoreReview(plan) {
    const panel = getRestorePanel();
    const { backup, teamChanges, gameChanges, liveGame } = plan;
    const damaged = plan.damaged || [];

    const teamLookup = new Map(
        [...plan.restorableTeams, ...plan.currentTeams].map((team) => [
            team.id,
            team
        ])
    );

    const exportedAt = new Date(backup.exportedAt);
    const exportedLabel = Number.isNaN(exportedAt.getTime())
        ? "an unknown date"
        : exportedAt.toLocaleString();

    const backupCounts = {
        teams: backup.data.teams.length,
        games: backup.data.games.length,
        gameInProgress: Boolean(backup.data.liveGame)
    };

    const summaryItems = [];

    if (teamChanges.add.length) {
        summaryItems.push(
            `Add ${countLabel(teamChanges.add.length, "team")}: ${teamChanges.add
                .map(describeBackupTeam)
                .join(", ")}`
        );
    }

    if (gameChanges.add.length) {
        summaryItems.push(
            `Add ${countLabel(gameChanges.add.length, "completed game")}`
        );
    }

    if (teamChanges.same.length || gameChanges.same.length) {
        summaryItems.push(
            `Skip ${countLabel(teamChanges.same.length, "team")} and ${countLabel(
                gameChanges.same.length,
                "game"
            )} already on this device`
        );
    }

    const duplicates =
        teamChanges.duplicatesInFile + gameChanges.duplicatesInFile;

    if (duplicates) {
        summaryItems.push(
            `Ignore ${countLabel(duplicates, "duplicate copy", "duplicate copies")} inside the backup file`
        );
    }

    if (damaged.length) {
        summaryItems.push(
            `Leave out ${countLabel(damaged.length, "damaged item")} (listed below)`
        );
    }

    if (plan.incomingDeletedNew) {
        summaryItems.push(
            `Add ${countLabel(plan.incomingDeletedNew, "item")} to Recently Deleted (deleted on the device this backup came from)`
        );
    }

    if (plan.orphanGames) {
        summaryItems.push(
            `${countLabel(plan.orphanGames, "game")} belong to a team that isn't on this device or in the backup. They will be kept, but won't appear until that team exists.`
        );
    }

    const conflictCount =
        teamChanges.conflicts.length + gameChanges.conflicts.length;

    const conflictSection = conflictCount
        ? `
            <h4>Different from this device</h4>
            <p class="formNote restoreNote">
                These items are already on this device but differ from the backup.
                The current version is kept unless you choose otherwise.
            </p>
            ${renderConflictRows(teamChanges.conflicts, "team", teamLookup)}
            ${renderConflictRows(gameChanges.conflicts, "game", teamLookup)}
        `
        : "";

    // The backup's finished copy of the game being tracked here (see
    // analyzeCourt94Backup): kept out, and the coach is told why.
    const heldBackSection = plan.heldBackGames
        ? `
            <h4>Game in progress on this device</h4>
            <p class="restoreWarning">
                This backup has a finished copy of the game in progress on this device, so that copy will not be restored now.
                Finish and save this game first. Then restore this backup again to choose which version to keep.
            </p>
        `
        : "";

    let liveGameSection = "";

    if (liveGame) {
        const state = liveGame.snapshot.liveGameState;
        const liveGameLabel = `${describeBackupGame(state, teamLookup)} · ${state.period}`;

        liveGameSection = `
            <h4>Game in progress</h4>
            <p>${escapeBackupHtml(liveGameLabel)}</p>
            ${
                liveGame.blockedReason
                    ? `<p class="restoreWarning">${escapeBackupHtml(liveGame.blockedReason)}</p>`
                    : `
                        ${
                            liveGame.possibleDuplicate
                                ? `<p class="restoreWarning">A completed game with the same team, opponent and date is already saved. This game may already be finished. Restoring and saving it again would create a duplicate.</p>`
                                : ""
                        }
                        <label class="restoreCheckbox">
                            <input type="checkbox" id="restoreLiveGameCheckbox">
                            <span>Restore this game in progress (only if it was not finished and saved)</span>
                        </label>
                    `
            }
        `;
    }

    if (!planHasChanges(plan)) {
        panel.innerHTML = `
            <h3>Restore from Backup</h3>
            <p>Backup made ${escapeBackupHtml(exportedLabel)}: ${escapeBackupHtml(describeBackupCounts(backupCounts))}.</p>
            <p class="restoreSuccess">${
                damaged.length || (plan.keptDeleted || []).length
                    ? "Nothing else in this backup can be restored. Nothing on this device was changed."
                    : plan.heldBackGames
                        ? "Nothing else in this backup needs to be restored now."
                        : "Everything in this backup is already on this device. Nothing needs to be restored."
            }</p>
            ${renderDamagedSection(damaged)}
            ${renderKeptDeletedSection(plan, teamLookup)}
            ${heldBackSection}
            ${liveGameSection}
            <div class="formActions">
                <button class="cancelButton" type="button" data-restore-action="close">
                    Close
                </button>
            </div>
        `;
        panel.hidden = false;
        panel.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
    }

    panel.innerHTML = `
        <h3>Review Restore</h3>
        <p>Backup made ${escapeBackupHtml(exportedLabel)}: ${escapeBackupHtml(describeBackupCounts(backupCounts))}.</p>

        <h4>What will happen</h4>
        <ul class="restoreList">
            ${
                summaryItems.length
                    ? summaryItems
                          .map((item) => `<li>${escapeBackupHtml(item)}</li>`)
                          .join("")
                    : "<li>No new teams or games to add.</li>"
            }
            <li>Nothing on this device will be deleted.</li>
        </ul>

        ${renderDamagedSection(damaged)}
        ${renderKeptDeletedSection(plan, teamLookup)}
        ${conflictSection}
        ${heldBackSection}
        ${liveGameSection}

        <h4>Step 1: Save a safety backup of this device</h4>
        <p class="formNote restoreNote">
            Before anything changes, download a copy of everything currently on this device.
            Keep it until you've checked the restored teams and games.
        </p>
        <div class="backupActions">
            <button class="secondaryButton" type="button" data-restore-action="safety">
                Download Safety Backup
            </button>
        </div>
        <p id="safetyBackupStatus" class="backupStatus" role="status"></p>
        <label class="restoreCheckbox">
            <input type="checkbox" id="safetyBackupConfirm" disabled>
            <span>I have saved the safety backup file</span>
        </label>

        <h4>Step 2: Restore</h4>
        <div class="formActions">
            <button class="cancelButton" type="button" data-restore-action="cancel">
                Cancel
            </button>
            <button
                id="applyRestoreButton"
                class="saveButton"
                type="button"
                data-restore-action="apply"
                disabled
            >
                Restore
            </button>
        </div>
    `;
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function updateApplyRestoreButton() {
    const applyButton = document.getElementById("applyRestoreButton");
    const confirmBox = document.getElementById("safetyBackupConfirm");

    if (applyButton) {
        applyButton.disabled = !(
            restoreSafetyBackupSaved && confirmBox?.checked
        );
    }
}

function downloadSafetyBackup() {
    const status = document.getElementById("safetyBackupStatus");
    const confirmBox = document.getElementById("safetyBackupConfirm");

    try {
        const { backup, fileName } = exportCourt94Backup(
            "court94-safety-backup"
        );

        restoreSafetyBackupSaved = true;

        if (confirmBox) {
            confirmBox.disabled = false;
        }

        if (status) {
            status.textContent = `Safety backup downloaded as ${fileName} (${describeBackupCounts(backup.counts)}).`;
        }
    } catch (error) {
        console.error("Court94 safety backup failed:", error);

        if (status) {
            status.textContent =
                "Court94 couldn't create the safety backup, so the restore can't continue. Nothing was changed.";
        }
    }

    updateApplyRestoreButton();
}

function renderRestoreResult(result) {
    const panel = getRestorePanel();
    const lines = [
        `Added ${countLabel(result.addedTeams, "team")} and ${countLabel(result.addedGames, "completed game")}.`
    ];

    if (result.replacedTeams || result.replacedGames) {
        lines.push(
            `Replaced with the backup version: ${countLabel(result.replacedTeams, "team")}, ${countLabel(result.replacedGames, "game")}.`
        );
    }

    if (result.keptTeams || result.keptGames) {
        lines.push(
            `Kept the current version: ${countLabel(result.keptTeams, "team")}, ${countLabel(result.keptGames, "game")}.`
        );
    }

    if (result.skippedTeams || result.skippedGames) {
        lines.push(
            `Already on this device: ${countLabel(result.skippedTeams, "team")}, ${countLabel(result.skippedGames, "game")}.`
        );
    }

    if (result.liveGameRestored) {
        lines.push("The game in progress was restored.");
    }

    if (result.keptDeleted) {
        lines.push(
            `Kept deleted: ${countLabel(result.keptDeleted, "item")} deleted on this device.`
        );
    }

    if (result.restoredDeleted) {
        lines.push(
            `Restored from the backup: ${countLabel(result.restoredDeleted, "item")} deleted on this device more than ${RECENTLY_DELETED_DAYS} days ago.`
        );
    }

    if (result.addedToRecentlyDeleted) {
        lines.push(
            `Added to Recently Deleted: ${countLabel(result.addedToRecentlyDeleted, "item")}.`
        );
    }

    const damaged = result.damaged || [];

    if (damaged.length) {
        lines.push(
            `Not restored because ${damaged.length === 1 ? "it is" : "they are"} damaged: ${countLabel(damaged.length, "item")} (listed below).`
        );
    }

    panel.innerHTML = `
        <h3>Restore Complete</h3>
        <p class="restoreSuccess">Your backup was restored. Nothing on this device was deleted.</p>
        <ul class="restoreList">
            ${lines.map((line) => `<li>${escapeBackupHtml(line)}</li>`).join("")}
        </ul>
        ${
            damaged.length
                ? `
                    <h4>Not restored (damaged)</h4>
                    <p class="formNote restoreNote">
                        These items are still in the backup file, unchanged. Nothing on this device was changed by them.
                    </p>
                    ${renderDamagedItems(damaged)}
                `
                : ""
        }
        <p class="formNote restoreNote">
            Keep your safety backup file until you've checked your teams and games.
        </p>
        <div class="formActions">
            ${
                result.liveGameRestored
                    ? `<button class="secondaryButton" type="button" data-restore-action="openLiveGame">Open Game in Progress</button>`
                    : ""
            }
            <button class="saveButton" type="button" data-restore-action="close">
                Done
            </button>
        </div>
    `;
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "start" });

    pendingRestorePlan = null;
    restoreSafetyBackupSaved = false;
}

function confirmAndApplyRestore() {
    const plan = pendingRestorePlan;
    const panel = getRestorePanel();
    const confirmBox = document.getElementById("safetyBackupConfirm");

    if (!plan || !restoreSafetyBackupSaved || !confirmBox?.checked) {
        return;
    }

    const useBackupTeamIds = [
        ...panel.querySelectorAll("[data-use-backup-team]:checked")
    ].map((input) => input.dataset.useBackupTeam);

    const useBackupGameIds = [
        ...panel.querySelectorAll("[data-use-backup-game]:checked")
    ].map((input) => input.dataset.useBackupGame);

    const restoreLiveGame = Boolean(
        document.getElementById("restoreLiveGameCheckbox")?.checked
    );

    const restoreDeletedAnyway = Boolean(
        document.getElementById("restoreDeletedAnywayCheckbox")?.checked
    );

    const teamLookup = new Map(
        [...plan.restorableTeams, ...plan.currentTeams].map((team) => [
            team.id,
            team
        ])
    );

    const replaceNames = [
        ...plan.teamChanges.conflicts
            .filter((conflict) => useBackupTeamIds.includes(conflict.id))
            .map((conflict) => describeBackupTeam(conflict.current)),
        ...plan.gameChanges.conflicts
            .filter((conflict) => useBackupGameIds.includes(conflict.id))
            .map((conflict) => describeBackupGame(conflict.current, teamLookup))
    ];

    if (replaceNames.length > 0) {
        const confirmed = window.confirm(
            `Replace ${countLabel(replaceNames.length, "item")} on this device with the backup version?\n\n` +
            `${replaceNames.map((name) => `• ${name}`).join("\n")}\n\n` +
            "The current version will be replaced. Your safety backup file is the only way to get it back."
        );

        if (!confirmed) {
            return;
        }
    }

    try {
        const result = applyCourt94Restore(plan, {
            useBackupTeamIds,
            useBackupGameIds,
            restoreLiveGame,
            restoreDeletedAnyway
        });

        renderRestoreResult(result);
        renderRecentlyDeleted();

        // Show the new restore safety copy and updated storage (storage.js).
        if (typeof refreshStorageSettings === "function") {
            refreshStorageSettings();
        }
    } catch (error) {
        showRestoreMessage(
            error instanceof BackupFileError
                ? error.message
                : "Something went wrong, so nothing was restored. Your data was not changed."
        );
    }
}

function reviewRestoreText(text) {
    pendingRestorePlan = null;
    restoreSafetyBackupSaved = false;

    let backup;

    try {
        backup = parseCourt94Backup(text);
    } catch (error) {
        showRestoreMessage(
            error instanceof BackupFileError
                ? error.message
                : "This file isn't a Court94 backup. Nothing was restored."
        );
        return;
    }

    try {
        pendingRestorePlan = analyzeCourt94Backup(backup);
    } catch (error) {
        console.error("Court94 could not read the current data:", error);
        showRestoreMessage(
            "Court94 couldn't read the data currently on this device, so the restore was stopped to protect it. Nothing was changed."
        );
        return;
    }

    renderRestoreReview(pendingRestorePlan);
}

// ---------- Wiring ----------

function connectBackupControls() {
    const downloadButton = document.getElementById("downloadBackupButton");
    const chooseFileButton = document.getElementById("chooseRestoreFileButton");
    const fileInput = document.getElementById("restoreBackupInput");
    const backupStatus = document.getElementById("backupStatus");
    const panel = getRestorePanel();

    if (!downloadButton || !chooseFileButton || !fileInput || !panel) {
        return;
    }

    downloadButton.addEventListener("click", () => {
        try {
            const { backup, fileName } = exportCourt94Backup("court94-backup");

            backupStatus.textContent =
                `Backup downloaded as ${fileName} (${describeBackupCounts(backup.counts)}).`;
        } catch (error) {
            console.error("Court94 backup failed:", error);
            backupStatus.textContent =
                "Court94 couldn't read the data on this device, so no backup was made. Nothing was changed.";
        }
    });

    chooseFileButton.addEventListener("click", () => {
        fileInput.click();
    });

    fileInput.addEventListener("change", () => {
        const file = fileInput.files && fileInput.files[0];

        // Clear so choosing the same file again still triggers a review.
        fileInput.value = "";

        if (!file) {
            return;
        }

        if (file.size > BACKUP_MAX_FILE_BYTES) {
            showRestoreMessage(
                "This file is too large to be a Court94 backup. Nothing was restored."
            );
            return;
        }

        const reader = new FileReader();

        reader.onload = () => reviewRestoreText(String(reader.result));
        reader.onerror = () => {
            showRestoreMessage(
                "Court94 couldn't read that file. Nothing was restored."
            );
        };

        reader.readAsText(file);
    });

    // One delegated listener for everything inside the review panel, so
    // re-rendering the panel never stacks up duplicate handlers.
    panel.addEventListener("click", (event) => {
        const button = event.target.closest("[data-restore-action]");

        if (!button || button.disabled) {
            return;
        }

        const action = button.dataset.restoreAction;

        if (action === "safety") {
            downloadSafetyBackup();
        } else if (action === "apply") {
            confirmAndApplyRestore();
        } else if (action === "openLiveGame") {
            closeRestorePanel();
            openRestoredLiveGame();
        } else if (action === "cancel" || action === "close") {
            closeRestorePanel();
        }
    });

    panel.addEventListener("change", (event) => {
        if (event.target.id === "safetyBackupConfirm") {
            updateApplyRestoreButton();
        }
    });

    // Start fresh each time Settings is opened.
    document
        .getElementById("settingsBtn")
        ?.addEventListener("click", () => {
            closeRestorePanel();
            backupStatus.textContent = "";
        });
}

connectBackupControls();
