// Game-save safety copy.
//
// Court94 saves the game in progress (and Save Game saves the games list) in
// localStorage straight away. Browsers keep localStorage changes in memory
// and put them on disk a little later: Safari about half a second later,
// Chrome and Edge 5 seconds to a minute or more later. If the whole browser
// stops in between (it crashes, is force-quit, or the device loses power),
// those newest saves are gone.
//
// This keeps a second copy of the same values in IndexedDB, whose saves are
// on disk when they finish (a few milliseconds). Each save is numbered;
// localStorage keeps the number of its newest save (court94SaveNumber). When
// Court94 opens and the copy is newer than what localStorage kept when this
// page opened, the browser lost saves:
// - If nothing has happened on this page yet, the copy is put back and
//   Court94 reopens with it (as before).
// - If the coach has already tapped or saved something, nothing is replaced:
//   the lost saves are kept aside ("held") and the coach is asked what to do
//   (see the recovery panel below). They stay until the coach decides, also
//   through further crashes, and 30 days after that. Until then each can be
//   downloaded as an ordinary backup file (Settings → Recovered Game Data).
// After an automatic put-back, a short notice says so (it takes no taps).
//
// Tracking never waits for the copy: it's written in the background, and when
// a copy is already being written only the newest save waits for it.
//
// Right after a crash, Chrome and Edge can keep the copy's database locked for
// a while (the crashed browser is still shutting down). Opening it is retried
// until it works; until the check above has finished, no new copy is written,
// so a lost save can never be replaced by a newer one before it is found.

const SAFETY_DB_NAME = "court94Safety";
const SAFETY_STORE = "copies";
const SAVE_NUMBER_KEY = "court94SaveNumber";
const SAFETY_RESTORED_KEY = "court94SafetyRestored";
// Saves made before the opening check finished (the database was locked) are
// not in the copy yet. This keeps the save number from before the first of
// them, until a check has finished: a later opening then still finds the
// copy's lost saves, and never puts them back over those newer saves.
const SAFETY_UNCHECKED_KEY = "court94SafetyUncheckedFrom";
// Recently Deleted (backup.js) and the teams list travel with the games list:
// deleting or restoring a team changes all three, and a deleted item is in
// one list or the other, so a copy put back after a crash brings back all
// three together. Copies made by older versions have neither and leave them
// alone. (A team edit is never newer than a copy put back: localStorage keeps
// saves in order, so a copy is only newer when the later saves were lost.)
const SAFETY_DELETED_KEY = "court94Deleted";
const SAFETY_TEAMS_KEY = "court94Teams";
// Lost saves kept aside for the coach: "held-<save number>".
const SAFETY_HELD_PREFIX = "held-";
// Held saves the coach chose not to restore (or a version replaced by a
// restore) stay on this device this long, then are removed.
const SAFETY_HELD_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
// Opening the database: a new attempt when the last one failed, or has had
// no answer for this long (the earlier ones can still answer); less often
// after the first 30 seconds, and once a minute when 20 are waiting. It
// never stops trying, however long the session lasts.
const SAFETY_OPEN_RETRY_MS = 1000;
const SAFETY_OPEN_STALLED_MS = 2000;
const SAFETY_OPEN_SLOW_AFTER_MS = 30 * 1000;
const SAFETY_OPEN_SLOW_RETRY_MS = 15000;
const SAFETY_OPEN_MAX_WAITING = 20;
const SAFETY_OPEN_MANY_WAITING_RETRY_MS = 60000;
// Set before an automatic put-back reloads Court94: a short notice then.
const SAFETY_NOTICE_KEY = "court94SafetyRestoredNotice";
// The database still can't be opened after this long (some browsers keep it
// locked until they are restarted): a quiet note on the Home and Settings
// screens suggests restarting. Never shown on the Live Tracker.
const SAFETY_RESTART_NOTE_MS = 60 * 1000;

let safetyDb = null;
let safetyWriting = false;
let safetyPending = null;
let safetyCopiedGamesText = null;
let safetyCopiedDeletedText;
let safetyCopiedTeamsText;
let safetyLastNumber = 0;
let safetyUserActed = false;
// No copy is written until the opening check has finished.
let safetyChecked = false;
// The newest save number this page gave out (0: none yet).
let safetyOwnNumber = 0;
let safetyWriteFailures = 0;

// Set while a newer copy is being put back, so nothing writes the older
// in-memory game over it before Court94 reopens (see script.js pagehide).
let safetyRestoring = false;

function readSafetySaveNumber() {
    try {
        return Number(localStorage.getItem(SAVE_NUMBER_KEY) || 0) || 0;
    } catch (error) {
        return 0;
    }
}

// The newest save localStorage kept when this page opened, before this page
// saved anything.
const safetyStartNumber = readSafetySaveNumber();

// Set when an earlier page saved before its check finished.
const safetyUncheckedFrom = (() => {
    try {
        const text = localStorage.getItem(SAFETY_UNCHECKED_KEY);
        return text === null ? null : Number(text) || 0;
    } catch (error) {
        return null;
    }
})();

// Opens the database, retrying until it works. The promise never fails: a
// copy waits until the database can be used.
function openSafetyDb() {
    if (safetyDb) {
        return safetyDb;
    }

    const opening = new Promise((resolve) => {
        const startedAt = Date.now();
        let opened = false;
        let waiting = 0;
        let lastAttemptAt = 0;
        let timer = null;

        const attempt = () => {
            lastAttemptAt = Date.now();

            let request;

            try {
                request = indexedDB.open(SAFETY_DB_NAME, 1);
            } catch (error) {
                return;
            }

            waiting += 1;
            let answered = false;

            const answer = () => {
                if (!answered) {
                    answered = true;
                    waiting -= 1;
                }
            };

            request.onupgradeneeded = () => {
                request.result.createObjectStore(SAFETY_STORE);
            };
            request.onsuccess = () => {
                answer();
                const db = request.result;

                // An earlier attempt already opened it.
                if (opened) {
                    db.close();
                    return;
                }

                opened = true;
                clearTimeout(timer);
                showSafetyRestartNote(false);

                // The browser closed it (for example a storage error): the
                // next copy opens it again.
                const forget = () => {
                    if (safetyDb === opening) {
                        safetyDb = null;
                    }
                };

                db.onclose = forget;
                db.onversionchange = () => {
                    db.close();
                    forget();
                };

                resolve(db);
            };
            request.onerror = (event) => {
                event.preventDefault();
                answer();
            };
            // Only while another page upgrades the database: wait for it.
            request.onblocked = () => {};
        };

        const tick = () => {
            if (opened) {
                return;
            }

            // A new attempt when none is waiting (the last one failed), or
            // the last one has had no answer for a while (it may never get
            // one); the waiting ones can still answer.
            const now = Date.now();
            const slow = now - startedAt > SAFETY_OPEN_SLOW_AFTER_MS;
            let pause;

            if (now - startedAt >= SAFETY_RESTART_NOTE_MS) {
                showSafetyRestartNote(true);
            }

            if (waiting === 0) {
                pause = slow ? SAFETY_OPEN_SLOW_RETRY_MS : SAFETY_OPEN_RETRY_MS;
            } else if (waiting >= SAFETY_OPEN_MAX_WAITING) {
                pause = SAFETY_OPEN_MANY_WAITING_RETRY_MS;
            } else {
                pause = slow ? SAFETY_OPEN_SLOW_RETRY_MS : SAFETY_OPEN_STALLED_MS;
            }

            if (now - lastAttemptAt >= pause) {
                attempt();
            }

            timer = setTimeout(tick, SAFETY_OPEN_RETRY_MS);
        };

        attempt();
        timer = setTimeout(tick, SAFETY_OPEN_RETRY_MS);
    });

    safetyDb = opening;
    return opening;
}

function newSafetySaveNumber() {
    // Always above every earlier save, including saves made in another tab
    // and saves made before the device's clock was turned back.
    return Math.max(
        Date.now(),
        safetyLastNumber + 1,
        readSafetySaveNumber() + 1
    );
}

// Called after every save of the game in progress, including the save that
// clears it after Save Game, and after a backup is restored.
function copyGameSave() {
    if (safetyRestoring || typeof indexedDB === "undefined") {
        return;
    }

    try {
        const number = newSafetySaveNumber();

        if (!safetyChecked && localStorage.getItem(SAFETY_UNCHECKED_KEY) === null) {
            localStorage.setItem(SAFETY_UNCHECKED_KEY, String(safetyStartNumber));
        }

        localStorage.setItem(SAVE_NUMBER_KEY, String(number));
        safetyLastNumber = number;
        safetyOwnNumber = number;
        safetyPending = {
            number,
            recoveryText: localStorage.getItem(LIVE_GAME_STORAGE_KEY),
            gamesText: localStorage.getItem(GAMES_STORAGE_KEY),
            deletedText: localStorage.getItem(SAFETY_DELETED_KEY),
            teamsText: localStorage.getItem(SAFETY_TEAMS_KEY)
        };
    } catch (error) {
        console.error("Court94 couldn't number the save:", error);
        return;
    }

    writeSafetyCopy();
}

async function writeSafetyCopy() {
    // Before the opening check has finished, the newest save just waits.
    if (!safetyChecked || safetyWriting || !safetyPending) {
        return;
    }

    safetyWriting = true;
    const copy = safetyPending;
    safetyPending = null;

    try {
        await putSafetyCopy(
            copy,
            // These lists only change when a game is saved, or something is
            // deleted or restored (or a team is edited).
            copy.gamesText !== safetyCopiedGamesText ||
                copy.deletedText !== safetyCopiedDeletedText ||
                copy.teamsText !== safetyCopiedTeamsText
        );
        safetyCopiedGamesText = copy.gamesText;
        safetyCopiedDeletedText = copy.deletedText;
        safetyCopiedTeamsText = copy.teamsText;
        safetyWriteFailures = 0;
    } catch (error) {
        console.error("Court94 couldn't write the game safety copy:", error);

        // The connection may be broken: open it again for the next copy, and
        // write this one again unless a newer save is already waiting.
        safetyDb = null;
        safetyWriteFailures += 1;

        if (!safetyPending) {
            safetyPending = copy;
        }

        safetyWriting = false;
        setTimeout(
            writeSafetyCopy,
            Math.min(30000, SAFETY_OPEN_RETRY_MS * 2 ** Math.min(safetyWriteFailures, 5))
        );
        return;
    }

    safetyWriting = false;
    writeSafetyCopy();
}

// Writes one numbered copy. Inside one transaction, each record is replaced
// only by a newer one, so a copy that finishes late (for example from
// another tab) never replaces a newer copy.
async function putSafetyCopy(copy, includeGames) {
    const db = await openSafetyDb();

    await new Promise((resolve, reject) => {
        const transaction = db.transaction(SAFETY_STORE, "readwrite", {
            durability: "strict"
        });
        const store = transaction.objectStore(SAFETY_STORE);

        const putIfNewer = (key, record) => {
            const existing = store.get(key);

            existing.onsuccess = () => {
                if (!existing.result || existing.result.number < record.number) {
                    store.put(record, key);
                }
            };
        };

        putIfNewer("game", {
            number: copy.number,
            recoveryText: copy.recoveryText
        });

        if (includeGames) {
            putIfNewer("games", {
                number: copy.number,
                gamesText: copy.gamesText,
                deletedText: copy.deletedText,
                teamsText: copy.teamsText
            });
        }

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

function readAllSafetyRecords(db) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(SAFETY_STORE, "readonly");
        const store = transaction.objectStore(SAFETY_STORE);
        const records = {};
        const request = store.openCursor();

        request.onsuccess = () => {
            const cursor = request.result;

            if (cursor) {
                records[String(cursor.key)] = cursor.value;
                cursor.continue();
            }
        };
        transaction.oncomplete = () => resolve(records);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

// One read-write transaction on the copies: change(store) puts or deletes.
async function changeSafetyRecords(change) {
    const db = await openSafetyDb();

    await new Promise((resolve, reject) => {
        const transaction = db.transaction(SAFETY_STORE, "readwrite", {
            durability: "strict"
        });

        change(transaction.objectStore(SAFETY_STORE));
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

function writeSaveCopyValue(storageKey, value) {
    if (value === null || value === undefined) {
        localStorage.removeItem(storageKey);
        return localStorage.getItem(storageKey) === null;
    }

    localStorage.setItem(storageKey, value);
    return localStorage.getItem(storageKey) === value;
}

function readLocalText(key) {
    try {
        return localStorage.getItem(key);
    } catch (error) {
        return null;
    }
}

// Puts the whole copy back and reopens (nothing has happened on this page
// yet). Returns false if it couldn't, with localStorage as it was.
function putBackLostSaves(game, games, currentNumber) {
    safetyRestoring = true;

    const previous = {
        recoveryText: readLocalText(LIVE_GAME_STORAGE_KEY),
        gamesText: readLocalText(GAMES_STORAGE_KEY),
        deletedText: readLocalText(SAFETY_DELETED_KEY),
        teamsText: readLocalText(SAFETY_TEAMS_KEY),
        number: readLocalText(SAVE_NUMBER_KEY)
    };

    try {
        // The games list is put back only if its copy is newer than what
        // localStorage kept (it may have been copied long before), and with
        // it Recently Deleted and the teams when the copy has them.
        const restoreGames = games && games.number > currentNumber;
        const restoreDeleted = restoreGames && "deletedText" in games;
        const restoreTeams = restoreGames && "teamsText" in games;
        const restored =
            (!restoreTeams || writeSaveCopyValue(SAFETY_TEAMS_KEY, games.teamsText)) &&
            (!restoreDeleted || writeSaveCopyValue(SAFETY_DELETED_KEY, games.deletedText)) &&
            (!restoreGames || writeSaveCopyValue(GAMES_STORAGE_KEY, games.gamesText)) &&
            writeSaveCopyValue(LIVE_GAME_STORAGE_KEY, game.recoveryText) &&
            writeSaveCopyValue(SAVE_NUMBER_KEY, String(game.number));

        if (!restored) {
            throw new Error("The restored saves didn't read back correctly.");
        }
    } catch (error) {
        console.error("Court94 couldn't put back the lost saves:", error);

        try {
            writeSaveCopyValue(GAMES_STORAGE_KEY, previous.gamesText);
            writeSaveCopyValue(SAFETY_DELETED_KEY, previous.deletedText);
            writeSaveCopyValue(SAFETY_TEAMS_KEY, previous.teamsText);
            writeSaveCopyValue(LIVE_GAME_STORAGE_KEY, previous.recoveryText);
            writeSaveCopyValue(SAVE_NUMBER_KEY, previous.number);
        } catch (putBackError) {
            console.error("Court94 couldn't undo the restore:", putBackError);
        }

        safetyRestoring = false;
        return false;
    }

    // Reopen on the restored game: the screen Court94 was on may have been
    // lost in the same crash.
    try {
        const restoredGame = JSON.parse(game.recoveryText || "null")?.liveGameState;

        if (restoredGame) {
            localStorage.setItem(
                "court94CurrentScreen",
                restoredGame.summaryOpen ? "gameSummary" : "liveGame"
            );
        }
    } catch (error) {
        console.error("Court94 couldn't choose the screen to reopen on:", error);
    }

    console.warn("Court94 put back game saves the browser hadn't kept.");
    sessionStorage.setItem(SAFETY_RESTORED_KEY, String(game.number));

    try {
        sessionStorage.setItem(SAFETY_NOTICE_KEY, game.recoveryText ? "game" : "games");
    } catch (error) {
        console.error("Court94 couldn't note the recovery notice:", error);
    }

    location.reload();
    return true;
}

// As Court94 opens: find saves the browser lost. Put them back if nothing has
// happened on this page yet; otherwise keep them aside and ask the coach.
// Then copies can be written, and any saves kept aside are offered.
async function restoreLostSaves() {
    if (typeof indexedDB === "undefined") {
        return;
    }

    safetyLastNumber = Math.max(safetyLastNumber, safetyStartNumber);

    const db = await openSafetyDb();
    const records = await readAllSafetyRecords(db);
    const game = records.game || null;
    const games = records.games || null;

    // Saves made since this page opened: by this page (its own numbers) or by
    // another Court94 tab (any other number).
    const currentNumber = readSafetySaveNumber();
    const otherTabSaved = currentNumber !== (safetyOwnNumber || safetyStartNumber);
    // A copy above this was lost by the browser. (A copy another open tab
    // made is never above the number that tab put in localStorage.)
    // Saves an earlier page made before its check finished don't count as
    // copied: the copy's lost saves are older than them.
    const startNumber =
        safetyUncheckedFrom === null
            ? safetyStartNumber
            : Math.min(safetyUncheckedFrom, safetyStartNumber);
    const keptNumber = otherTabSaved
        ? Math.max(currentNumber, startNumber)
        : startNumber;

    const gameLost = Boolean(game) && game.number > keptNumber;
    const gamesLost = Boolean(games) && games.number > keptNumber;

    if (gameLost || gamesLost) {
        const untouched =
            gameLost &&
            !safetyUserActed &&
            !safetyOwnNumber &&
            !otherTabSaved &&
            safetyUncheckedFrom === null &&
            sessionStorage.getItem(SAFETY_RESTORED_KEY) !== String(game.number);

        if (untouched && putBackLostSaves(game, games, safetyStartNumber)) {
            return;
        }

        await holdLostSaves(records, gameLost ? game : null, gamesLost ? games : null);
    }

    safetyChecked = true;

    try {
        localStorage.removeItem(SAFETY_UNCHECKED_KEY);
    } catch (error) {
        console.error("Court94 couldn't clear the unchecked-saves mark:", error);
    }

    // What this device has now may not be in the copy yet (saved while the
    // database was locked, in an earlier session): copy it now, not only at
    // the next tap. (Any lost saves are kept aside above first.)
    if (
        !safetyPending &&
        (readLocalText(LIVE_GAME_STORAGE_KEY) !== (game ? game.recoveryText : null) ||
            readLocalText(GAMES_STORAGE_KEY) !== (games ? games.gamesText : null) ||
            (games && "teamsText" in games && readLocalText(SAFETY_TEAMS_KEY) !== games.teamsText))
    ) {
        copyGameSave();
    }

    writeSafetyCopy();

    await removeOldHeldSaves(records);
    await offerHeldSaves();
    renderRecoveredCopies();
}

// Keeps lost saves aside (once per copy), unless this page already has
// exactly the same data.
async function holdLostSaves(records, game, games) {
    const number = Math.max(game?.number || 0, games?.number || 0);
    const key = SAFETY_HELD_PREFIX + number;

    if (records[key]) {
        return;
    }

    const sameGame =
        !game || game.recoveryText === readLocalText(LIVE_GAME_STORAGE_KEY);
    const sameGames =
        !games ||
        (games.gamesText === readLocalText(GAMES_STORAGE_KEY) &&
            (!("teamsText" in games) ||
                games.teamsText === readLocalText(SAFETY_TEAMS_KEY)));

    if (sameGame && sameGames) {
        return;
    }

    const held = {
        number,
        status: "pending",
        heldAt: Date.now(),
        recoveryText: game && !sameGame ? game.recoveryText : null,
        hasGame: Boolean(game && !sameGame),
        gamesText: games && !sameGames ? games.gamesText : null,
        teamsText: games && !sameGames && "teamsText" in games ? games.teamsText : null
    };

    // Kept even if it can't be offered right now: the next opening finds it.
    await changeSafetyRecords((store) => store.put(held, key));
    records[key] = held;
}

async function removeOldHeldSaves(records) {
    const now = Date.now();
    const old = Object.keys(records).filter((key) => {
        const held = records[key];

        return (
            key.startsWith(SAFETY_HELD_PREFIX) &&
            held &&
            held.status !== "pending" &&
            now - (held.resolvedAt || 0) > SAFETY_HELD_KEEP_MS
        );
    });

    if (old.length === 0) {
        return;
    }

    try {
        await changeSafetyRecords((store) => old.forEach((key) => store.delete(key)));
    } catch (error) {
        console.error("Court94 couldn't remove old recovered saves:", error);
    }
}

// ---------------------------------------------------------------------------
// Recovery panel: what the held saves contain, compared with what is on this
// device now, and the coach's choice.

function parseSafetyJson(text, fallback) {
    try {
        const value = JSON.parse(text);
        return value === null || value === undefined ? fallback : value;
    } catch (error) {
        return fallback;
    }
}

function describeHeldSaves(held) {
    const currentTeams = parseSafetyJson(readLocalText(SAFETY_TEAMS_KEY), []);
    const currentGames = parseSafetyJson(readLocalText(GAMES_STORAGE_KEY), []);
    const deleted = parseSafetyJson(readLocalText(SAFETY_DELETED_KEY), {});
    const deletedIds = new Set(
        (Array.isArray(deleted.items) ? deleted.items : []).map((entry) =>
            String(entry?.id)
        )
    );
    const teamIds = new Set((Array.isArray(currentTeams) ? currentTeams : []).map((team) => String(team?.id)));
    const gameIds = new Set((Array.isArray(currentGames) ? currentGames : []).map((game) => String(game?.id)));

    const heldTeams = parseSafetyJson(held.teamsText, []);
    const heldGames = parseSafetyJson(held.gamesText, []);

    // Only what this device doesn't have now (and hasn't deleted) is added.
    const missingTeams = (Array.isArray(heldTeams) ? heldTeams : []).filter(
        (team) => team && team.id !== undefined && !teamIds.has(String(team.id)) && !deletedIds.has(String(team.id))
    );
    const missingGames = (Array.isArray(heldGames) ? heldGames : []).filter(
        (game) => game && game.id !== undefined && !gameIds.has(String(game.id)) && !deletedIds.has(String(game.id))
    );
    // Saved on this device now in a different version: this device's version
    // is kept; the coach is told (the recovered version stays 30 days).
    const currentById = new Map((Array.isArray(currentGames) ? currentGames : []).map((game) => [String(game?.id), JSON.stringify(game)]));
    const differentGames = (Array.isArray(heldGames) ? heldGames : []).filter(
        (game) => game && currentById.has(String(game.id)) && currentById.get(String(game.id)) !== JSON.stringify(game)
    );

    const allTeams = [
        ...(Array.isArray(currentTeams) ? currentTeams : []),
        ...missingTeams
    ];

    const recovered = held.hasGame ? parseSafetyJson(held.recoveryText, {}) : {};
    const recoveredGame = recovered.liveGameState || null;
    const current = parseSafetyJson(readLocalText(LIVE_GAME_STORAGE_KEY), {});
    const currentGame = current.liveGameState || null;

    let gameSituation = "none";

    if (recoveredGame) {
        const id = recoveredGame.completedGameId;

        if (id && gameIds.has(String(id))) {
            gameSituation = "alreadySaved";
        } else if (id && deletedIds.has(String(id))) {
            gameSituation = "deleted";
        } else if (!currentGame) {
            gameSituation = "free";
        } else if (id && currentGame.completedGameId === id) {
            gameSituation = "sameGame";
        } else {
            gameSituation = "otherGame";
        }
    }

    return {
        held,
        missingTeams,
        missingGames,
        differentGames,
        allTeams,
        recoveredGame,
        recoveredActions: Array.isArray(recovered.liveActionHistory) ? recovered.liveActionHistory.length : 0,
        currentGame,
        currentActions: Array.isArray(current.liveActionHistory) ? current.liveActionHistory.length : 0,
        gameSituation
    };
}

// Anything left to offer?
function heldHasSomething(info) {
    return (
        info.missingTeams.length > 0 ||
        info.missingGames.length > 0 ||
        info.differentGames.length > 0 ||
        info.gameSituation !== "none"
    );
}

function safetyTeamName(teams, teamId) {
    const team = teams.find((item) => String(item?.id) === String(teamId));

    if (!team) {
        return "Your team";
    }

    return [team.schoolName, team.teamName].filter(Boolean).join(" ") || "Your team";
}

function safetyDateText(gameDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(gameDate || ""));

    if (!match) {
        return "";
    }

    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
        .toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function safetyGameLine(teams, game) {
    const date = safetyDateText(game.gameDate);

    return `${safetyTeamName(teams, game.teamId)} vs ${game.opponent || "Opponent"}${date ? ", " + date : ""}`;
}

function safetyTimeText(time) {
    return new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

let safetyHeldInfo = null;
let safetyPanelOpenedOnce = false;

async function offerHeldSaves() {
    let records;

    try {
        records = await readAllSafetyRecords(await openSafetyDb());
    } catch (error) {
        console.error("Court94 couldn't read the recovered saves:", error);
        return;
    }

    const pending = Object.keys(records)
        .filter((key) => key.startsWith(SAFETY_HELD_PREFIX) && records[key]?.status === "pending")
        .map((key) => ({ key, held: records[key] }))
        .sort((a, b) => a.held.number - b.held.number);

    for (const { key, held } of pending) {
        const info = describeHeldSaves(held);

        if (!heldHasSomething(info)) {
            // Everything in it is on this device already (or was saved or
            // deleted since): nothing to offer, nothing is lost.
            await resolveHeldSaves(key, held, "nothingMissing");
            continue;
        }

        info.key = key;
        safetyHeldInfo = info;
        showRecoveryButton(true);

        // Opened by itself once per opening, but never over the live tracker
        // or the game summary: there, the header button is enough.
        const screen = readLocalText("court94CurrentScreen");

        if (!safetyPanelOpenedOnce && screen !== "liveGame" && screen !== "gameSummary") {
            safetyPanelOpenedOnce = true;
            openRecoveryPanel();
        }

        return;
    }

    safetyHeldInfo = null;
    showRecoveryButton(false);
}

async function resolveHeldSaves(key, held, how, extra) {
    await changeSafetyRecords((store) => {
        store.put({ ...held, status: how, resolvedAt: Date.now() }, key);

        if (extra) {
            store.put(extra.record, extra.key);
        }
    });
}

// Restores what the held saves have that this device doesn't: missing teams
// and saved games are added (nothing on this device is removed), and the
// recovered game in progress is put back when it can be (no other game in
// progress, or the coach chose it over the same game's current version, which
// is then kept aside for 30 days). The new state is copied before reopening,
// so a crash right after this can't lose it.
async function restoreHeldSaves(info, useRecoveredVersion) {
    const restoreGame =
        info.gameSituation === "free" ||
        (info.gameSituation === "sameGame" && useRecoveredVersion);

    const currentTeams = parseSafetyJson(readLocalText(SAFETY_TEAMS_KEY), []);
    const currentGames = parseSafetyJson(readLocalText(GAMES_STORAGE_KEY), []);
    const teamsText = info.missingTeams.length
        ? JSON.stringify([...(Array.isArray(currentTeams) ? currentTeams : []), ...info.missingTeams])
        : readLocalText(SAFETY_TEAMS_KEY);
    const gamesText = info.missingGames.length
        ? JSON.stringify([...(Array.isArray(currentGames) ? currentGames : []), ...info.missingGames])
        : readLocalText(GAMES_STORAGE_KEY);
    const currentRecoveryText = readLocalText(LIVE_GAME_STORAGE_KEY);
    const recoveryText = restoreGame ? info.held.recoveryText : currentRecoveryText;
    const deletedText = readLocalText(SAFETY_DELETED_KEY);
    const number = newSafetySaveNumber();

    safetyRestoring = true;

    const previous = {
        teamsText: readLocalText(SAFETY_TEAMS_KEY),
        gamesText: readLocalText(GAMES_STORAGE_KEY),
        recoveryText: currentRecoveryText,
        number: readLocalText(SAVE_NUMBER_KEY)
    };

    try {
        const written =
            writeSaveCopyValue(SAFETY_TEAMS_KEY, teamsText) &&
            writeSaveCopyValue(GAMES_STORAGE_KEY, gamesText) &&
            writeSaveCopyValue(LIVE_GAME_STORAGE_KEY, recoveryText) &&
            writeSaveCopyValue(SAVE_NUMBER_KEY, String(number));

        if (!written) {
            throw new Error("The restored data didn't read back correctly.");
        }
    } catch (error) {
        console.error("Court94 couldn't restore the recovered saves:", error);

        try {
            writeSaveCopyValue(SAFETY_TEAMS_KEY, previous.teamsText);
            writeSaveCopyValue(GAMES_STORAGE_KEY, previous.gamesText);
            writeSaveCopyValue(LIVE_GAME_STORAGE_KEY, previous.recoveryText);
            writeSaveCopyValue(SAVE_NUMBER_KEY, previous.number);
        } catch (putBackError) {
            console.error("Court94 couldn't undo the restore:", putBackError);
        }

        safetyRestoring = false;
        alert("Court94 couldn't restore the recovered game data. Nothing was changed, and it is still kept. Please try again.");
        return;
    }

    safetyLastNumber = number;
    safetyOwnNumber = number;

    // What is left to offer later: the recovered game in progress, if another
    // game is in progress now.
    // When the coach kept the current version of the same game, the
    // recovered version is kept aside for 30 days.
    const keepGameForLater = info.gameSituation === "otherGame";
    const keptCurrent = info.gameSituation === "sameGame" && !useRecoveredVersion;
    const heldAfter = keepGameForLater
        ? { ...info.held, gamesText: null, teamsText: null }
        : { ...info.held, status: keptCurrent ? "keptCurrent" : "restored", resolvedAt: Date.now() };

    try {
        await changeSafetyRecords((store) => {
            store.put({ number, recoveryText }, "game");
            store.put({ number, gamesText, deletedText, teamsText }, "games");
            store.put(heldAfter, info.key);

            if (restoreGame && info.gameSituation === "sameGame" && currentRecoveryText) {
                store.put(
                    {
                        number,
                        status: "replaced",
                        heldAt: Date.now(),
                        resolvedAt: Date.now(),
                        hasGame: true,
                        recoveryText: currentRecoveryText,
                        gamesText: null,
                        teamsText: null
                    },
                    SAFETY_HELD_PREFIX + number + "-replaced"
                );
            }
        });
    } catch (error) {
        // localStorage has it; the held copy stays pending and is checked
        // again on the next opening (nothing missing then: nothing offered).
        console.error("Court94 couldn't copy the restored data:", error);
    }

    if (restoreGame) {
        const restored = parseSafetyJson(recoveryText, {}).liveGameState;

        try {
            localStorage.setItem(
                "court94CurrentScreen",
                restored?.summaryOpen ? "gameSummary" : "liveGame"
            );
        } catch (error) {
            console.error("Court94 couldn't choose the screen to reopen on:", error);
        }
    }

    location.reload();
}

async function dismissHeldSaves(info, how) {
    try {
        await resolveHeldSaves(info.key, info.held, how);
    } catch (error) {
        console.error("Court94 couldn't record the choice:", error);
    }

    closeRecoveryPanel();
    await offerHeldSaves();
    renderRecoveredCopies();
}

// --- Display ---------------------------------------------------------------

function showRecoveryButton(show) {
    let button = document.getElementById("recoveredDataButton");

    if (!button && show) {
        button = document.createElement("button");
        button.id = "recoveredDataButton";
        button.className = "recoveredDataButton";
        button.type = "button";

        const title = document.createElement("span");
        title.className = "recoveredDataTitle";
        title.textContent = "Recovered game data";

        const hint = document.createElement("span");
        hint.className = "recoveredDataHint";
        hint.textContent = "Tap to review";

        button.append(title, hint);
        button.addEventListener("click", openRecoveryPanel);

        const warning = document.getElementById("recoveryWarning");

        if (warning?.parentNode) {
            warning.parentNode.insertBefore(button, warning.nextSibling);
        } else {
            document.body.prepend(button);
        }
    }

    if (button) {
        button.hidden = !show;
    }

    // The landscape tracker moves the game title over while it shows.
    document.body.classList.toggle("recoveredDataVisible", Boolean(show));
}

function closeRecoveryPanel() {
    document.getElementById("recoveryPanel")?.remove();
}

function safetySavedText(time) {
    const date = new Date(time);
    const clock = safetyTimeText(time);

    return date.toDateString() === new Date().toDateString()
        ? "today at " + clock
        : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " at " + clock;
}

function openRecoveryPanel() {
    if (!safetyHeldInfo) {
        return;
    }

    // Compared again with this device as it is now (a game may have been
    // saved since the panel was last shown).
    const info = { ...describeHeldSaves(safetyHeldInfo.held), key: safetyHeldInfo.key };

    if (!heldHasSomething(info)) {
        dismissHeldSaves(info, "nothingMissing");
        return;
    }

    closeRecoveryPanel();

    const overlay = document.createElement("div");
    overlay.id = "recoveryPanel";
    overlay.className = "recoveryPanelOverlay";

    const panel = document.createElement("div");
    panel.className = "recoveryPanel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "recoveryPanelTitle");

    const add = (tag, className, text) => {
        const element = document.createElement(tag);

        if (className) {
            element.className = className;
        }

        if (text !== undefined) {
            element.textContent = text;
        }

        panel.appendChild(element);
        return element;
    };

    const title = add("h2", "recoveryPanelTitle", "Recovered game data");
    title.id = "recoveryPanelTitle";

    add(
        "p",
        "recoveryPanelText",
        "Court94 found saved game data from before the app closed unexpectedly."
    );
    add(
        "p",
        "recoveryPanelTime",
        `Last saved ${safetySavedText(heldSavedTime(info.held))}.`
    );

    const list = add("ul", "recoveryPanelList");
    const item = (text) => {
        const li = document.createElement("li");
        li.textContent = text;
        list.appendChild(li);
    };

    if (["free", "sameGame", "otherGame"].includes(info.gameSituation)) {
        item(
            `Game in progress: ${safetyGameLine(info.allTeams, info.recoveredGame)} (${info.recoveredActions} ${info.recoveredActions === 1 ? "entry" : "entries"})`
        );
    }

    info.missingGames.slice(0, 5).forEach((game) => item(`Saved game: ${safetyGameLine(info.allTeams, game)}`));

    if (info.missingGames.length > 5) {
        item(`and ${info.missingGames.length - 5} more saved games`);
    }

    info.missingTeams.forEach((team) => item(`Team: ${safetyTeamName([team], team.id)}`));

    if (info.gameSituation === "alreadySaved" || info.gameSituation === "deleted") {
        item(
            `Game in progress: ${safetyGameLine(info.allTeams, info.recoveredGame)} (${info.recoveredActions} ${info.recoveredActions === 1 ? "entry" : "entries"})`
        );
    }

    const notes = [];

    if (info.gameSituation === "alreadySaved") {
        notes.push("This game was saved after Court94 reopened, so the saved game is kept.");
    }

    if (info.gameSituation === "deleted") {
        notes.push("This game was deleted after Court94 reopened (see Recently Deleted).");
    }

    if (info.differentGames.length > 0) {
        notes.push(
            `A different version of ${info.differentGames.length === 1 ? "this saved game" : "these saved games"} is on this device now and is kept: ${info.differentGames.slice(0, 3).map((game) => safetyGameLine(info.allTeams, game)).join("; ")}.`
        );
    }

    if (notes.length) {
        notes.push("The recovered versions stay on this device for 30 days (Settings → Recovered Game Data).");
        add("p", "recoveryPanelText", notes.join(" "));
    }

    const buttons = [];
    const button = (label, className, onClick) => {
        const element = document.createElement("button");
        element.type = "button";
        element.className = className;
        element.textContent = label;
        element.addEventListener("click", onClick);
        buttons.push(element);
    };

    const hasLists = info.missingGames.length > 0 || info.missingTeams.length > 0;

    const status = document.createElement("p");
    status.className = "recoveryPanelStatus";
    status.setAttribute("role", "status");

    const downloadButton = () =>
        button("Download a copy", "recoveryPanelSecondary", () => {
            status.textContent = downloadHeldCopy(info.held);
        });

    // Same game: choosing a version is the whole decision ("Keep current
    // version" already means not restoring), so no "Don't restore" here.
    let offerDontRestore = true;

    if (info.gameSituation === "sameGame") {
        add(
            "p",
            "recoveryPanelText",
            `This game is also open on this device now, with ${info.currentActions} ${info.currentActions === 1 ? "entry" : "entries"}. Choose which version to keep. The other version is kept on this device for 30 days.`
        );
        button("Use recovered version", "recoveryPanelPrimary", () => restoreHeldSaves(info, true));
        button("Keep current version", "recoveryPanelSecondary", () => {
            if (hasLists) {
                restoreHeldSaves(info, false);
            } else {
                dismissHeldSaves(info, "keptCurrent");
            }
        });
        offerDontRestore = false;
    } else if (info.gameSituation === "otherGame") {
        add(
            "p",
            "recoveryPanelText",
            `Another game is in progress now (${safetyGameLine(info.allTeams, info.currentGame)}). The recovered game in progress can be restored after that game is saved; Court94 will offer it again then.`
        );

        if (hasLists) {
            button("Restore saved games and teams now", "recoveryPanelPrimary", () => restoreHeldSaves(info, false));
        }
    } else if (info.gameSituation === "free" || hasLists) {
        button("Restore", "recoveryPanelPrimary", () => restoreHeldSaves(info, true));
    } else {
        // Only information left (saved or deleted since, other versions).
        button("OK", "recoveryPanelPrimary", () => dismissHeldSaves(info, "seen"));
        downloadButton();
        const row = add("div", "recoveryPanelButtons");
        buttons.forEach((element) => row.appendChild(element));
        panel.appendChild(status);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        return;
    }

    downloadButton();
    button("Not now", "recoveryPanelSecondary", closeRecoveryPanel);

    if (offerDontRestore) {
        button("Don't restore", "recoveryPanelDanger", () => {
            if (
                confirm(
                    "Don't restore this game data?\n\n" +
                    "Court94 will stop asking about it. A copy stays on this device for 30 days (Settings → Recovered Game Data), then it is removed."
                )
            ) {
                dismissHeldSaves(info, "dismissed");
            }
        });
    }

    const row = add("div", "recoveryPanelButtons");
    buttons.forEach((element) => row.appendChild(element));
    panel.appendChild(status);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// Download a copy: the held saves as an ordinary Court94 backup file (the
// format of Settings → Download Backup), so Restore from Backup can bring
// them back on this device or any other, with all its usual checks.

function heldSavedTime(held) {
    return held.number > 1e12 ? held.number : held.heldAt;
}

function buildHeldBackup(held) {
    const heldTeams = parseSafetyJson(held.teamsText, null);
    const heldGames = parseSafetyJson(held.gamesText, null);
    const games = Array.isArray(heldGames) ? heldGames : [];
    const snapshot = held.hasGame ? parseSafetyJson(held.recoveryText, null) : null;
    const liveGame =
        snapshot && typeof snapshot === "object" && snapshot.liveGameState ? snapshot : null;

    // The copy's teams, and any team its games need that only this device
    // has now (so the file restores on its own, also on another device).
    const teams = Array.isArray(heldTeams) ? [...heldTeams] : [];
    const teamIds = new Set(teams.map((team) => String(team?.id)));
    const neededIds = new Set(
        [...games.map((game) => game?.teamId), liveGame?.liveGameState?.teamId]
            .filter((id) => id !== undefined && id !== null)
            .map(String)
    );
    const currentTeams = parseSafetyJson(readLocalText(SAFETY_TEAMS_KEY), []);

    (Array.isArray(currentTeams) ? currentTeams : []).forEach((team) => {
        const id = String(team?.id);

        if (neededIds.has(id) && !teamIds.has(id)) {
            teams.push(team);
            teamIds.add(id);
        }
    });

    return {
        app: BACKUP_APP_NAME,
        backupFormat: BACKUP_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        counts: {
            teams: teams.length,
            games: games.length,
            gameInProgress: Boolean(liveGame),
            recentlyDeleted: 0
        },
        data: {
            teams,
            games,
            liveGame,
            deleted: []
        }
    };
}

// Returns the message to show.
function downloadHeldCopy(held) {
    try {
        const backup = buildHeldBackup(held);
        const fileName = `court94-recovered-${formatBackupFileTime(new Date(heldSavedTime(held)))}.json`;

        downloadCourt94File(fileName, JSON.stringify(backup, null, 2));

        return `Downloaded as ${fileName}. To bring it back later, use Settings → Restore from Backup.`;
    } catch (error) {
        console.error("Court94 couldn't download the recovered data:", error);
        return "Court94 couldn't download a copy. The recovered data is still kept on this device.";
    }
}

function describeHeldContents(held) {
    const parts = [];
    const snapshot = held.hasGame ? parseSafetyJson(held.recoveryText, {}) : {};
    const state = snapshot.liveGameState;

    if (state) {
        const asList = (text) => {
            const list = parseSafetyJson(text, []);
            return Array.isArray(list) ? list : [];
        };
        const allTeams = [...asList(held.teamsText), ...asList(readLocalText(SAFETY_TEAMS_KEY))];
        const entries = Array.isArray(snapshot.liveActionHistory) ? snapshot.liveActionHistory.length : 0;

        parts.push(`Game in progress: ${safetyGameLine(allTeams, state)} (${entries} ${entries === 1 ? "entry" : "entries"})`);
    }

    const games = parseSafetyJson(held.gamesText, null);

    if (Array.isArray(games)) {
        parts.push(`${games.length} saved ${games.length === 1 ? "game" : "games"}`);
    }

    const teams = parseSafetyJson(held.teamsText, null);

    if (Array.isArray(teams)) {
        parts.push(`${teams.length} ${teams.length === 1 ? "team" : "teams"}`);
    }

    return parts.join(" · ") || "Game data";
}

const SAFETY_STATUS_TEXT = {
    pending: "Waiting for your choice.",
    restored: "Restored.",
    keptCurrent: "You kept the current version.",
    replaced: "The version you replaced with the recovered one.",
    dismissed: "Not restored.",
    seen: "Not restored."
};

// Settings → Backup & Restore: every recovered copy still on this device,
// each with Download a copy. Hidden when there are none.
async function renderRecoveredCopies() {
    const anchor = document.getElementById("safetyCopyBlock");

    if (!anchor?.parentNode) {
        return;
    }

    let records;

    try {
        records = await readAllSafetyRecords(await openSafetyDb());
    } catch (error) {
        console.error("Court94 couldn't list the recovered game data:", error);
        return;
    }

    const kept = Object.keys(records)
        .filter((key) => {
            const held = records[key];

            return (
                key.startsWith(SAFETY_HELD_PREFIX) &&
                held &&
                held.status !== "nothingMissing" &&
                (held.status === "pending" ||
                    Date.now() - (held.resolvedAt || 0) <= SAFETY_HELD_KEEP_MS)
            );
        })
        .map((key) => ({ key, held: records[key] }))
        .sort((a, b) => heldSavedTime(b.held) - heldSavedTime(a.held));

    let block = document.getElementById("recoveredCopiesBlock");

    if (kept.length === 0) {
        if (block) {
            block.hidden = true;
        }

        return;
    }

    if (!block) {
        block = document.createElement("div");
        block.id = "recoveredCopiesBlock";
        block.className = "safetyCopyBlock recoveredCopiesBlock";
        anchor.parentNode.insertBefore(block, anchor.nextSibling);
    }

    block.hidden = false;
    block.replaceChildren();

    const heading = document.createElement("h4");
    heading.textContent = "Recovered Game Data";

    const note = document.createElement("p");
    note.className = "formNote";
    note.textContent =
        "Game data Court94 found after it closed unexpectedly. Each copy stays on this device for 30 days after you decide what to do with it. Download a copy to keep it longer; Restore from Backup brings it back.";

    const status = document.createElement("p");
    status.className = "backupStatus";
    status.setAttribute("role", "status");

    block.append(heading, note);

    kept.forEach(({ key, held }) => {
        const row = document.createElement("div");
        row.className = "recoveredCopyRow";

        const text = document.createElement("p");
        text.className = "recoveredCopyText";

        const when = document.createElement("strong");
        when.textContent = `Saved ${safetySavedText(heldSavedTime(held))}`;

        const what = document.createElement("span");
        what.textContent = describeHeldContents(held);

        const state = document.createElement("span");
        state.className = "recoveredCopyState";
        state.textContent =
            (SAFETY_STATUS_TEXT[held.status] || "") +
            (held.status === "pending"
                ? ""
                : ` Kept on this device until ${new Date((held.resolvedAt || 0) + SAFETY_HELD_KEEP_MS).toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`);

        text.append(when, what, state);

        const actions = document.createElement("div");
        actions.className = "backupActions";

        const download = document.createElement("button");
        download.type = "button";
        download.className = "secondaryButton";
        download.textContent = "Download a copy";
        download.addEventListener("click", () => {
            status.textContent = downloadHeldCopy(held);
        });
        actions.appendChild(download);

        if (held.status === "pending" && safetyHeldInfo?.key === key) {
            const review = document.createElement("button");
            review.type = "button";
            review.className = "primaryButton";
            review.textContent = "Review";
            review.addEventListener("click", openRecoveryPanel);
            actions.prepend(review);
        }

        row.append(text, actions);
        block.appendChild(row);
    });

    block.appendChild(status);
}

// A short notice after Court94 put back lost saves by itself. It never takes
// a tap (taps go through to the screen below) and goes away after a few
// seconds, so tracking carries on.
// It covers no score, title or stat button: over the Court94 banner when the
// banner is on screen (portrait), otherwise at the bottom edge (the landscape
// Live Tracker hides the banner and leaves the bottom clear).
function showSafetyNotice(text) {
    const notice = document.createElement("div");
    notice.id = "safetyNotice";
    notice.className = "safetyNotice";
    notice.setAttribute("role", "status");
    notice.textContent = text;

    const banner = document.querySelector(".appHeader")?.getBoundingClientRect();

    if (banner && banner.height > 0 && banner.bottom >= 80) {
        notice.classList.add("safetyNoticeOverBanner");
        notice.style.top = `${Math.round(banner.top + banner.height / 2)}px`;
    }

    document.body.appendChild(notice);

    setTimeout(() => notice.classList.add("safetyNoticeHiding"), 6000);
    setTimeout(() => notice.remove(), 6600);
}

// Shown while the database has stayed locked for over a minute. A plain note
// (nothing to tap) on the Home screen and in Settings → Backup & Restore only,
// so a game being tracked is never interrupted. Removed once it opens.
let safetyRestartNoteShown = false;

function showSafetyRestartNote(show) {
    if (show === safetyRestartNoteShown) {
        return;
    }

    safetyRestartNoteShown = show;

    const places = [
        ["safetyRestartNoteHome", document.querySelector("#homeScreen .homeMenu")],
        ["safetyRestartNoteSettings", document.getElementById("safetyCopyBlock")?.parentNode]
    ];

    places.forEach(([id, place]) => {
        document.getElementById(id)?.remove();

        if (!show || !place) {
            return;
        }

        const note = document.createElement("p");
        note.id = id;
        note.className = "safetyRestartNote";
        note.setAttribute("role", "note");
        note.textContent =
            "Court94's extra safety copy isn't responding on this device. Your games are still being saved as usual. When you aren't tracking a game, close the browser completely (or swipe Court94 away) and open Court94 again to turn it back on.";

        if (id === "safetyRestartNoteHome") {
            // Below the menu, so nothing tappable moves.
            place.parentNode.insertBefore(note, place.nextSibling);
        } else {
            place.appendChild(note);
        }
    });
}

(() => {
    let kind = null;

    try {
        kind = sessionStorage.getItem(SAFETY_NOTICE_KEY);
        sessionStorage.removeItem(SAFETY_NOTICE_KEY);
    } catch (error) {
        return;
    }

    if (kind) {
        showSafetyNotice(
            kind === "game"
                ? "Game recovered: Court94 put back your latest entries from before the app closed unexpectedly."
                : "Games recovered: Court94 put back your latest saved games from before the app closed unexpectedly."
        );
    }
})();

// The coach acted before the opening check finished: lost saves are then kept
// aside and offered, never put back over what the coach is doing.
["pointerdown", "touchstart", "mousedown", "keydown"].forEach((type) => {
    document.addEventListener(
        type,
        () => {
            safetyUserActed = true;
        },
        { capture: true, once: true }
    );
});

// If the check fails, it is tried again; until it has worked, no new copy is
// written, so saves the browser lost can't be replaced before they are found.
function runSafetyCheck(failures = 0) {
    restoreLostSaves().catch((error) => {
        console.error("Court94 couldn't check the game safety copy:", error);
        setTimeout(() => runSafetyCheck(failures + 1), Math.min(30000, 2000 * (failures + 1)));
    });
}

runSafetyCheck();
