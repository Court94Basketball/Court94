# Court94 — Development Roadmap and Known Reports

**Status of this document:** Historic reports and requests from development conversations and game testing through October 2026. These are **not verified against the current code**. Before changing anything, inspect the actual repository, reproduce the issue, and confirm priority with the owner. Work on **one task at a time**.

## Highest near-term priority (owner decision, December 9, 2026)

- [ ] **Shot charts for both teams (our team and the opponent, equally important).** Approved direction; **design layouts must be approved before coding** (court layout, zone boundaries, live tracking interface, reporting layout; the owner will provide visual references).
  - Game Setup and Edit Game Setup: Off / Made Shots Only / Made and Missed Shots, chosen separately for each team; each team's last choice is remembered.
  - Our team "Made and Missed" switches on Individual Shooting Stats automatically, with a clear explanation. Opponent "Made and Missed" adds red Miss 2 / Miss 3 buttons only when it is selected.
  - Live tracking: after every eligible shot (2s and 3s; never free throws) one tap on a half court records the location and returns to the Live Tracker automatically; Skip is always available. Shots with an unknown shooter are charted as team shots.
  - High school court dimensions first. Precise shot coordinates are stored separately from zone classifications, so zones can be refined later without changing saved data.
  - Reports: per game and aggregate, for our team (whole team and each player) and the opponent (team-level scoring and scouting): scoring locations, points by zone, and percentages only where misses were tracked. Incomplete or partial tracking and shots without a location are shown clearly; linked player/team statistics are never counted twice.
  - Must work offline and survive saving, crash recovery, Undo, backups, Recently Deleted and future cloud sync.
  - Not dependent on Recently Deleted testing, cloud sync or the next production release; that preparation work is kept as it is.
  - Known limitations of Stage 2 Season Shot Charts (recorded December 12, 2026, for future consideration; the owner asked not to expand Stage 2 to address them):
    - [ ] **Season with no games.** Like the rest of Reports, the Season Shot Charts section appears only when the selected season has at least one completed game. A coach who picks a season with no games cannot reach the "All seasons" option from there; they must pick a season that has games.
    - [x] **Single-game Zones view: different values for the two teams (found in the full-game endurance test, December 13, 2026).** **Completed and released December 19, 2026 (production b0644f0145, main 7ce2eeb).** A game's Shot Chart (live Summary and saved reports) now offers the same four displays for Our Team and Opponents — Total points (default), FG%, Made / attempted, Shot locations — drawn by the same code as Season Shot Charts; the choice is kept between games until Court94 is closed; table Zone | Pts | Made | Made–Att | FG%. Core scouting need: points by zone in a scouted team's game reports even when misses are charted. Tested on staging 3f3b8b3464 and on the owner's iPad in production.
    - [ ] **Opponent names spelled differently.** Opponents are grouped by name, ignoring capitals and extra spaces only. Different spellings of the same school (for example "Central" and "Central HS") appear as separate opponents in the opponent list (each with its game count), so their games are not combined in a single-opponent report. "All opponents" still includes every game.

## Outstanding reliability priority — before cloud synchronization (owner decision, December 19, 2026)

- [ ] **Chromium: a hard force-close under heavy CPU load can lose the newest game data.** Pre-existing (production dda754a51a and b0644f0145 alike); not an iPad issue. In a controlled test (`court94-test-tools/pw-durab-ab.js`), every browser process was force-killed 6–10 seconds after the last action of a brand-new session while every CPU core was busy. The game in progress was lost in 13 of 20 runs on dda754a51a and 9 of 20 on b0644f0145 (a chance difference; the saving code is identical). The IndexedDB safety copy rescued a few. Idle Chromium kept 80 of 80, even with a kill 0.1 seconds after the last action; WebKit (every iPad browser) kept 24 of 24, loaded or idle. It explains the one 10-of-13 test result of December 14, 2026.
  - Affects Chromium-based devices (Android tablets, Chromebooks, Windows and Mac Chrome/Edge) only when the whole browser crashes, is force-quit or loses power within seconds of tracking while the device is heavily loaded.
  - Must be investigated and addressed before cloud synchronization, because sync adds more storage writes and relies on the device copy being complete. Details: `supabase-plan/docs/game-zones-display-results.md` and `court94-release-tools/known-issues.txt`.

## Highest development priority after the first production sync release (owner decision, December 20, 2026)

- [ ] **Edit Completed Games, starting with Correct a Basket.** Real in-season need (December 2026): a 2-point basket was credited to the wrong player; the team score was right, but both players' statistics were wrong. Cloud synchronization stays the immediate priority (the owner declined adding 6–8 working days before it). **No implementation until the first production sync release is out and the specification and screens are approved.** Assessment: `supabase-plan/docs/reassign-basket-assessment.md`.
  - **Correct player attribution:** move a made basket (+1, +2, +3) from one player to another, in the same game and period.
  - **Reassign unknown team baskets:** credit a team basket with an unknown shooter to a player, and the reverse.
  - **Must keep unchanged:** team score, team shooting totals (FG, 3PT, FT), the charted shot's location, the period and lineup plus/minus. Only the player credited changes; the players' game and period totals move with the basket, using the same arithmetic as the live tracker.
  - **Never guess.** Where the original lineup cannot be reliably established (scoring/lineup tracking was off, or the recorded lineups do not show the new player on the floor for that basket), Court94 does not infer or change who was on the floor and leaves lineup records and plus/minus exactly as recorded, and says so plainly to the coach. Whether such a correction is still allowed (with that notice) or blocked is decided in the specification. Likewise, when several charted shots could be the basket, the coach picks the shot; when the basket was not charted, no shot is changed.
  - Keep the previous version so a correction can be undone. Each game carries its own list of corrections (what, when), included in backups and sync. Every corrected game passes the same checks as a restored backup before it is saved.
  - Proof of correctness before release: the same game tracked twice through the live tracker (once crediting player A, once player B), then corrected from A to B, must produce identical statistics in every field.
  - Later parts, after Correct a Basket: correcting other individual and team statistics, and correcting shot locations after reviewing film. Same pattern: same permanent ID, new version, edit list, linked totals kept consistent.
  - **Cloud architecture requirement (must hold in the first sync release, so no restructuring later):** a correction is a new revision of the same game ID; every earlier version is kept on the server; an upload based on an older copy is refused and goes to the coach's choice, never silently overwritten; season reports recalculate from saved games. Recorded in `supabase-plan/docs/cloud-sync-mvp-plan.md`, section 9.

## Outstanding usability improvement — after Stage 2 iPad testing (owner decision, December 13, 2026)

- [ ] **Unfinished game: replace-confirmation wording and the Unfinished game bar.** Found in Stage 2 iPad testing on staging 5084cecb1f and reproduced on production 0b0783e270 (present in both; not caused by shot charts). Starting a new game while one is unfinished asks "Delete the unfinished game … All of its stats will be permanently deleted." Tapping OK deletes nothing yet: the old game is replaced only when the new game is actually started (Start Game on the setup screen). Leaving the New Game form keeps it, and the "Unfinished game vs …" bar keeps showing, so it looks as if the delete failed. No data is lost or damaged.
  - Approved direction (option 1): **keep the existing safety logic unchanged.** Change the message to say the unfinished game will be deleted when the new game starts and is kept if the coach goes back without starting. While a replacement has been chosen, the bar reads something like "Unfinished game vs Test1 — will be replaced when the new game starts".
  - Code: `confirmReplaceUnfinishedGame`, `openNewGameScreen`, the Start Game check and `updateUnfinishedGameBar` in `script.js`. Reproduction script: `court94-test-tools/dev-tests/shot-charts/repro-unfinished-replace.js`.

## First: safety, inspection, and deployment diagnosis

- [ ] **Read-only project audit.** Identify source files, entry points, dependencies, local/dev run method, Git state, storage mechanism, and deployment configuration. Do not edit in the initial review.
- [x] **Protect saved teams and games.** Investigate persistence and design a safe backup/export-and-restore strategy. Clearing iPad browser history/site data previously caused teams to disappear. Confirm exactly where and how state is stored before any migration.
  - **Completed October 2026:** Backup & Restore released in Settings (`backup.js`). Coaches can download a backup of teams, rosters, completed games, and the game in progress, and restore it with validation, duplicate prevention, conflict choices, and a required safety backup. Tested on Windows and iPad (Safari, Private Browsing, Home Screen shortcut). Data is still stored only on each device; cloud accounts/sync remain future work.
- [ ] **Verify public site / 404 issue.** On October 15, 2026, court94.com was showing 404 after a privacy setting had been changed. Determine current hosting/domain/public-access status; do not assume it's still broken.
- [ ] **Verify deployed version.** Earlier pushes sometimes failed to show recent changes (including SUB IN/SUB OUT UI). Compare actual Git commit, build, and live site before assuming source changes are deployed.

## Bugs from full-game testing — prioritize after audit

- [ ] **Live Summary: player offensive rebounds missing.** Player O-rebound actions were recorded on player cards, but the live Summary did not display them during the second full-game test. Check column selection, calculation, rendering, and whether historical game data is affected.
- [ ] **Double-tap zoom during live tracking on iPad.** Accidental zoom persisted even after adding `touch-action: manipulation` to player point/stat button selectors. Investigate real iPad Safari/PWA behavior rather than relying only on desktop emulation. Do not disable accessibility zoom globally without discussion.
- [ ] **Team Turnovers missing in team setup/edit.** Team Turnovers was not appearing as an available selectable stat when building/editing a team, despite being part of the intended stat set.
- [ ] **Editing Game Setup during an in-progress game.** Adding a player stat in Game Setup did not show the new card after choosing Continue Game; the workaround had been returning Home and editing the team. Recheck state hydration and active game configurations.

## Features / workflow refinements — require specification first

- [ ] **Link player offensive and defensive rebounds to team totals.** Player rebounds should contribute to corresponding team counts; retain independent team rebound buttons for events where the player is unknown. Undo must avoid mismatches/double counts. Define semantics for manually entered team-only actions.
- [ ] **Running score / points total on live tracker.** Show the in-game total without adding clutter. Decide whether team points derive solely from player +1/+2/+3 or have an independent input path.
- [ ] **Save and resume unfinished games.** Store full in-progress game state and resume it exactly, including lineup, stats, substitutions, pending substitutions, and settings. Distinguish In Progress from Past Games; define safe failure/recovery behavior.
- [ ] **Link team 3PT events to overall team FG totals.** A 3PT make should contribute a team FGA and FGM; a 3PT miss should contribute an FGA. Undo must reverse all linked increments exactly once. Validate whether current build already does this.
- [ ] **Consider linking player +1 scoring to team free throws.** Define whether +1 always represents made FT and how missed attempts are entered before implementing.
- [ ] **Substitution workflow regression coverage.** Tests for SUB OUT/IN in either order, pending highlights, queueing multiple substitutions, first-in/first-out pairing, unmatched pending players, original starters, bench divider, and stats usability while swaps are pending. This area has been reported to work very well; avoid gratuitous redesign.

## Future exploration — not approved immediate work

- [x] **Shot chart.** Suggested by an external coach as a potential differentiator. **Moved to the highest near-term priority on December 9, 2026** (see the top of this document).
- [ ] **Season/stat reporting refinements.** Confirm actual season totals and calculations before proposing expansion.
- [ ] **Season statistics: per-game averages plus season point totals.** Player season statistics should primarily display per-game averages for counting statistics, while also prominently displaying each player's total season points. Shooting percentages must continue to use total makes divided by total attempts, based only on Full-coverage games (never an average of game percentages). Eventually consider a toggle between averages and totals. Before building, verify how "games played" is counted (the current report may count games a player did not play in).
- [ ] **Returning players and varsity career points (optional feature).**
  - Give players persistent identities across seasons.
  - When a coach adds a returning player, suggest possible matches and ask for confirmation rather than relying on names alone.
  - Allow a player to change jersey numbers between seasons.
  - Track varsity career points across multiple seasons, separately from JV statistics.
  - Allow coaches to enter verified previous varsity points as an opening balance.
  - Display progress toward 1,000- and 2,000-point milestones.
  - Keep this feature optional.
  - Treat the official scorebook as authoritative.
  - Consider future Excel import of previous season totals.
- [ ] **Game Notes (requested by the owner, December 2026; not yet approved for building).**
  - An optional notes box directly above the Save Game button on the final Game Summary page.
  - Notes can be added or edited after a game has been saved.
  - Notes must work offline and be included in backups and, later, cloud sync.
  - Planned data shape: one text field `notes` on the game (kept with the game in progress until it is saved). Backup validation already requires `notes` to be text.
- [ ] **Edit Completed Games (requested by the owner, December 2026).** **Now the highest priority after the first production sync release; see that section near the top of this document.**
  - Coaches can return to a saved game and correct statistics and game information.
  - The permanent game ID is kept; the edited game replaces the saved one with the same ID.
  - Season reports and averages update automatically (they are calculated from saved games).
  - Linked statistics (for example player points and team field goals, period totals) and lineup plus/minus data must stay consistent; the editing rules need their own specification and approval first.
  - Keep the previous version so a mistaken edit can be undone. The planned cloud database already keeps every revision and refuses edits made from an older version.
- [ ] **Team Only / Scouting Mode (requested by the owner, December 12, 2026; not yet approved for building; after shot charts Stage 2).**
  - Purpose: scout other teams from game film without creating individual players or a roster.
  - No roster or starting five required; no player cards or substitutions.
  - Large team-level scoring and statistic buttons for both teams.
  - Optional shot charts for both teams: Made shots only, or Made and missed shots.
  - Individual game shot charts, and aggregate scouting reports with points per game by zone.
  - Full offline use, backup protection (including backup validation and Recently Deleted) and future cloud synchronization, like every other game.
  - Confirmed again by the owner on December 12, 2026: individual game and aggregate scouting reports; full offline, backup and eventual cloud synchronization support. Not to be built until shot charts Stage 2 is complete.
  - Notes for the specification (to verify when it is designed): the tracker already accepts team-level shots with no shooter (unknown-shooter TEAM buttons), and Stage 1 shot charts already store such shots as team shots with no player. Open questions include how a scouted game is told apart from our own games so it never mixes into our season statistics, which team a scouting game belongs to, and how Stage 2 scouting reports would combine scouted games with games played against that opponent.
- [ ] **Forced Turnovers (requested by the owner, December 12, 2026; not yet approved for building).**
  - An optional defensive team statistic: turnovers forced by our defense, told apart from unforced opponent turnovers.
  - Linked opponent turnovers and steals must be accounted for without double counting, with correct Undo.
  - Game totals, season averages and defensive reporting.
  - Untracked games must be told apart from games with zero forced turnovers (never averaged in as zero).
  - **Existing-code discrepancy to resolve in the specification (found December 12, 2026):** the current statistic stored as `forcedTurnovers` actually counts *all* opponent turnovers, forced and unforced. It is labelled "Opp TO" on the tracker and Game Setup, and "Forced TO's" / "Forced Turnovers" in reports. Saved games and backups already use it with that meaning. The new statistic therefore needs its own stored name (so older games are never reinterpreted), and the report labels need care. One example: the summary comparison pairs our Turnovers with `forcedTurnovers`. Our player steals (`steals`) and the opponent statistics (`opponentSteals`) exist and need clear linking rules.
- [ ] **Discard Unfinished Game option (potential future improvement, recorded December 13, 2026; not approved for building).** A dedicated, clearly labelled way to throw away an unfinished game on purpose (for example from the Unfinished game bar or the game's own screen), separate from starting a new game. To consider in its specification: a strong confirmation, whether a discarded unfinished game should go to Recently Deleted so it can be recovered, and keeping the current rule that a game is never lost just by leaving a screen or closing Court94.
- [ ] **Demo vs Team Edition behavior.** Audit whether the intended three-completed-game demo limit is implemented and reliable. Avoid changing plans or pricing without approval.

## Suggested order for the first paid Claude Code session

1. Inspect the project in **read-only mode** and report architecture, Git/deployment state, data storage, and testing approach.
2. Agree on safe Git backup/branch and a data-preservation plan.
3. Resolve any current production accessibility issue **only if it still exists**.
4. Select **one** bug from the full-game test list; diagnose, implement narrowly, test, then ask before commit/push/deploy.

## Acceptance criteria for every fix

- Existing teams/games remain intact and readable.
- Relevant team and player stats and Undo stay consistent.
- Substitutions and current-five tracking still work.
- Touchscreen use is tested or clearly flagged for owner testing on a real iPad.
- Owner gets an understandable summary and specific tests.
- No automatic release or deployment without owner approval.
