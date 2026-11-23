// Court94 account sign-in (Supabase Auth, email + password): the core.
//
// No screen code here (auth-panel.js draws the sign-in card), so the same core
// can later serve a landing page or a /login/ page on the same site.
//
// What it does and does not touch:
// - It keeps the sign-in in localStorage under its own key, court94AuthSession,
//   plus court94AuthPreviousAccount (the last account's ID and a masked email,
//   for the shared-device notice). It never reads, changes or removes teams,
//   games, the game in progress, recovery data or backups.
// - Nothing is uploaded or downloaded: it only signs in, signs out, renews the
//   sign-in and reads the account's own status (pending, beta, active, disabled).
// - Tokens never go into URLs, the console or messages on screen.
// - Only the publishable key is accepted (see auth-config.js).
//
// Everything is inside one function so its names can't collide with the
// tracker's own script files; the only names it adds are Court94Auth and
// COURT94_AUTH_CONFIG (from auth-config.js).
(function () {
    "use strict";

    const SESSION_KEY = "court94AuthSession";
    const PREVIOUS_KEY = "court94AuthPreviousAccount";
    const TIMEOUT_MS = 15000;
    const RENEW_BEFORE_SECONDS = 60;

    // phase:  "off" (not set up) | "signed-out" | "signing-in" | "confirm-switch" | "signed-in"
    // access: "none" | "checking" | "allowed" | "pending" | "offline" | "unknown"
    let state = {
        phase: "off",
        account: null,
        access: "none",
        message: "",
        messageKind: "",
        previousHint: ""
    };
    let config = null;
    let session = null;
    let pendingSession = null;
    let generation = 0;
    let checking = null;
    const listeners = new Set();

    // ---------- Settings ----------

    function keyRole(key) {
        const parts = key.split(".");

        if (parts.length !== 3) {
            return "";
        }

        try {
            const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
            return typeof payload.role === "string" ? payload.role : "";
        } catch (error) {
            return "invalid";
        }
    }

    function readConfig() {
        const raw = window.COURT94_AUTH_CONFIG || {};
        const url = typeof raw.supabaseUrl === "string" ? raw.supabaseUrl.trim().replace(/\/+$/, "") : "";
        const key = typeof raw.publishableKey === "string" ? raw.publishableKey.trim() : "";

        if (!url && !key) {
            return null;
        }

        if (!/^https:\/\/[a-z0-9]{10,40}\.supabase\.co$/.test(url)) {
            console.warn("Court94 account: the Supabase address in auth/auth-config.js isn't valid, so sign-in is off.");
            return null;
        }

        const role = keyRole(key);
        const isPublishable = /^sb_publishable_[\x21-\x7e]+$/.test(key) || role === "anon";

        if (!isPublishable) {
            console.warn("Court94 account: auth/auth-config.js must hold the publishable key only, so sign-in is off.");
            return null;
        }

        return { url, key };
    }

    // ---------- Network ----------

    // Returns { status, json }. status 0 = no answer (offline, blocked or
    // timed out). Nothing here is ever logged.
    async function request(method, path, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        const headers = { apikey: config.key };

        if (options.body !== undefined) {
            headers["Content-Type"] = "application/json";
        }

        if (options.token) {
            headers.Authorization = `Bearer ${options.token}`;
        }

        try {
            const response = await fetch(config.url + path, {
                method,
                headers,
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: controller.signal,
                cache: "no-store",
                credentials: "omit",
                redirect: "error"
            });
            let json = null;

            try {
                json = await response.json();
            } catch (error) {
                json = null;
            }

            return { status: response.status, json };
        } catch (error) {
            return { status: 0, json: null };
        } finally {
            clearTimeout(timer);
        }
    }

    function isOffline() {
        return navigator.onLine === false;
    }

    // ---------- Stored sign-in ----------

    function sessionFromAnswer(json) {
        if (!json || typeof json.access_token !== "string" || typeof json.refresh_token !== "string") {
            return null;
        }

        const user = json.user || {};

        if (typeof user.id !== "string" || !user.id) {
            return null;
        }

        const now = Math.floor(Date.now() / 1000);
        const expiresAt = Number.isFinite(json.expires_at)
            ? json.expires_at
            : now + (Number.isFinite(json.expires_in) ? json.expires_in : 3600);

        return {
            v: 1,
            accessToken: json.access_token,
            refreshToken: json.refresh_token,
            expiresAt,
            user: { id: user.id, email: typeof user.email === "string" ? user.email : "" }
        };
    }

    function isValidStored(value) {
        return Boolean(
            value &&
            value.v === 1 &&
            typeof value.accessToken === "string" &&
            typeof value.refreshToken === "string" &&
            Number.isFinite(value.expiresAt) &&
            value.user &&
            typeof value.user.id === "string" &&
            value.user.id
        );
    }

    function readStoredSession() {
        let raw = null;

        try {
            raw = localStorage.getItem(SESSION_KEY);
        } catch (error) {
            return null;
        }

        if (raw === null) {
            return null;
        }

        try {
            const value = JSON.parse(raw);

            if (isValidStored(value)) {
                return value;
            }
        } catch (error) {
            // Damaged: removed below.
        }

        removeStoredSession();
        return null;
    }

    function storeSession(value) {
        try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(value));
            return true;
        } catch (error) {
            return false;
        }
    }

    function removeStoredSession() {
        try {
            localStorage.removeItem(SESSION_KEY);
        } catch (error) {
            // Nothing else to do: the sign-in is forgotten in memory anyway.
        }
    }

    // "jordan@school.org" -> "j•••@school.org" (shown to the next coach on a
    // shared device, so the full address of the previous coach is never kept).
    function maskEmail(email) {
        const at = String(email || "").indexOf("@");

        if (at < 1) {
            return "another account";
        }

        return `${email[0]}•••${email.slice(at)}`;
    }

    function readPrevious() {
        try {
            const value = JSON.parse(localStorage.getItem(PREVIOUS_KEY) || "null");
            return value && typeof value.id === "string" ? value : null;
        } catch (error) {
            return null;
        }
    }

    function storePrevious(user) {
        try {
            localStorage.setItem(PREVIOUS_KEY, JSON.stringify({ id: user.id, hint: maskEmail(user.email) }));
        } catch (error) {
            // Only used for the shared-device notice.
        }
    }

    // ---------- State ----------

    function publicState() {
        return {
            phase: state.phase,
            account: state.account ? { email: state.account.email } : null,
            access: state.access,
            message: state.message,
            messageKind: state.messageKind,
            previousHint: state.previousHint
        };
    }

    function setState(changes) {
        state = { ...state, ...changes };
        const snapshot = publicState();

        listeners.forEach((listener) => {
            try {
                listener(snapshot);
            } catch (error) {
                console.error("Court94 account: a sign-in display failed to update.");
            }
        });
    }

    function signedInState(value, changes = {}) {
        return {
            phase: "signed-in",
            account: { id: value.user.id, email: value.user.email },
            access: "checking",
            message: "",
            messageKind: "",
            previousHint: "",
            ...changes
        };
    }

    function endSession(message, messageKind = "warn") {
        generation += 1;
        session = null;
        removeStoredSession();
        setState({ phase: "signed-out", account: null, access: "none", message, messageKind, previousHint: "" });
    }

    // ---------- Renewing the sign-in ----------

    // Another tab may already have renewed it; use that copy if it is newer.
    function adoptNewerStored() {
        const stored = readStoredSession();

        if (stored && session && stored.user.id === session.user.id && stored.expiresAt > session.expiresAt) {
            session = stored;
        }
    }

    // Returns true when the sign-in is usable, false when it isn't (the state
    // then says why: expired = signed out; offline/unknown = kept for later).
    async function renew() {
        const current = session;
        const myGeneration = generation;
        const answer = await request("POST", "/auth/v1/token?grant_type=refresh_token", {
            body: { refresh_token: current.refreshToken }
        });

        if (myGeneration !== generation || session !== current) {
            return Boolean(session);
        }

        const renewed = answer.status === 200 ? sessionFromAnswer(answer.json) : null;

        if (renewed && renewed.user.id === current.user.id) {
            session = renewed;
            storeSession(renewed);
            return true;
        }

        if (answer.status === 0 || answer.status === 429 || answer.status >= 500) {
            setState({ access: answer.status === 0 ? "offline" : "unknown" });
            return false;
        }

        endSession("Your sign-in has expired. Please sign in again. Teams and games on this device are unchanged.");
        return false;
    }

    async function usableToken() {
        if (!session) {
            return null;
        }

        adoptNewerStored();

        if (session.expiresAt - Math.floor(Date.now() / 1000) > RENEW_BEFORE_SECONDS) {
            return session.accessToken;
        }

        if (isOffline()) {
            setState({ access: "offline" });
            return null;
        }

        return (await renew()) ? session.accessToken : null;
    }

    // ---------- Account status ----------

    async function runAccessCheck() {
        if (!session) {
            return;
        }

        if (isOffline()) {
            setState({ access: "offline" });
            return;
        }

        const current = session;
        const myGeneration = generation;
        setState({ access: "checking" });

        let token = await usableToken();

        if (!token || myGeneration !== generation) {
            return;
        }

        const path = `/rest/v1/profiles?select=status&user_id=eq.${encodeURIComponent(current.user.id)}`;
        let answer = await request("GET", path, { token });

        // The server no longer accepts this sign-in: renew once and retry.
        if ((answer.status === 401 || answer.status === 403) && myGeneration === generation && session) {
            if (!(await renew()) || myGeneration !== generation) {
                return;
            }

            token = session.accessToken;
            answer = await request("GET", path, { token });
        }

        if (myGeneration !== generation || !session) {
            return;
        }

        if (answer.status === 0) {
            setState({ access: "offline" });
            return;
        }

        if (answer.status === 401 || answer.status === 403) {
            endSession("Your sign-in has expired. Please sign in again. Teams and games on this device are unchanged.");
            return;
        }

        if (answer.status !== 200 || !Array.isArray(answer.json)) {
            setState({ access: "unknown" });
            return;
        }

        const status = answer.json[0] && answer.json[0].status;

        if (status === "beta" || status === "active") {
            setState({ access: "allowed" });
        } else if (status === "disabled") {
            const endedToken = session.accessToken;
            endSession("This account has been disabled, so you've been signed out. Teams and games on this device are unchanged. Contact Court94 if this is a mistake.", "error");
            request("POST", "/auth/v1/logout?scope=local", { token: endedToken });
        } else {
            // "pending", or no profile yet: no cloud access.
            setState({ access: "pending" });
        }
    }

    function checkAccess() {
        if (!checking) {
            checking = runAccessCheck().finally(() => {
                checking = null;
            });
        }

        return checking;
    }

    // ---------- Sign in / sign out ----------

    function signInError(answer) {
        const code = answer.json && (answer.json.error_code || answer.json.error);

        if (answer.status === 0) {
            return isOffline()
                ? "You're offline. Sign in when you have internet. Court94 keeps working on this device."
                : "Court94 couldn't reach the account service. Check the internet connection and try again.";
        }

        if (code === "email_not_confirmed") {
            return "This account hasn't been confirmed yet. Contact Court94.";
        }

        if (code === "user_banned") {
            return "This account can't sign in. Contact Court94.";
        }

        if (answer.status === 400 || answer.status === 401 || answer.status === 422) {
            return "Email or password is incorrect.";
        }

        if (answer.status === 429) {
            return "Too many sign-in attempts. Wait a few minutes and try again.";
        }

        if (answer.status >= 500) {
            return "The account service isn't available right now. Try again later. Court94 keeps working on this device.";
        }

        return `Sign-in didn't work (error ${answer.status}). Try again.`;
    }

    function finishSignIn(value) {
        session = value;
        const remembered = storeSession(value);
        storePrevious(value.user);
        setState(signedInState(value, remembered ? {} : {
            message: "You're signed in, but this device couldn't remember it, so you'll need to sign in again next time.",
            messageKind: "warn"
        }));
        return checkAccess();
    }

    async function signIn(email, password) {
        if (!config) {
            return { ok: false };
        }

        if (state.phase !== "signed-out") {
            return { ok: false };
        }

        const address = String(email || "").trim();

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
            setState({ message: address ? "That email address doesn't look right." : "Enter your email address.", messageKind: "error" });
            return { ok: false };
        }

        if (!password) {
            setState({ message: "Enter your password.", messageKind: "error" });
            return { ok: false };
        }

        if (isOffline()) {
            setState({ message: signInError({ status: 0 }), messageKind: "error" });
            return { ok: false };
        }

        const myGeneration = ++generation;
        setState({ phase: "signing-in", message: "", messageKind: "" });

        const answer = await request("POST", "/auth/v1/token?grant_type=password", {
            body: { email: address, password }
        });

        if (myGeneration !== generation) {
            return { ok: false };
        }

        const value = answer.status === 200 ? sessionFromAnswer(answer.json) : null;

        if (!value) {
            setState({ phase: "signed-out", message: signInError(answer), messageKind: "error" });
            return { ok: false };
        }

        // Shared device: a different account was used here before. Nothing is
        // stored until the coach confirms.
        const previous = readPrevious();

        if (previous && previous.id !== value.user.id) {
            pendingSession = value;
            setState({ phase: "confirm-switch", previousHint: previous.hint || "another account" });
            return { ok: false, needsConfirmation: true };
        }

        await finishSignIn(value);
        return { ok: true };
    }

    async function confirmSwitch() {
        if (state.phase !== "confirm-switch" || !pendingSession) {
            return;
        }

        const value = pendingSession;
        pendingSession = null;
        await finishSignIn(value);
    }

    function cancelSwitch() {
        if (state.phase !== "confirm-switch" || !pendingSession) {
            return;
        }

        const token = pendingSession.accessToken;
        pendingSession = null;
        generation += 1;
        setState({ phase: "signed-out", message: "Not signed in. Nothing on this device was changed.", messageKind: "ok", previousHint: "" });
        request("POST", "/auth/v1/logout?scope=local", { token });
    }

    // Signs out on this device straight away, even offline; then asks the
    // server to end the sign-in too (when there is internet).
    function signOut() {
        if (!session) {
            return;
        }

        const token = session.accessToken;
        endSession("You're signed out. Teams and games on this device are unchanged.", "ok");

        if (!isOffline()) {
            request("POST", "/auth/v1/logout?scope=local", { token });
        }
    }

    // ---------- Other tabs, connection changes ----------

    function followOtherTabs() {
        const stored = readStoredSession();

        if (!stored) {
            if (session) {
                generation += 1;
                session = null;
                setState({ phase: "signed-out", account: null, access: "none", message: "Signed out in another Court94 tab or window.", messageKind: "ok" });
            }

            return;
        }

        if (session && stored.user.id === session.user.id) {
            if (stored.expiresAt > session.expiresAt) {
                session = stored;
            }

            return;
        }

        generation += 1;
        pendingSession = null;
        session = stored;
        setState(signedInState(stored));
        checkAccess();
    }

    function start() {
        config = readConfig();

        if (!config) {
            return;
        }

        state.phase = "signed-out";
        const stored = readStoredSession();

        if (stored) {
            session = stored;
            state = signedInState(stored);
            checkAccess();
        }

        window.addEventListener("storage", (event) => {
            if (event.key === SESSION_KEY || event.key === null) {
                followOtherTabs();
            }
        });

        window.addEventListener("online", () => {
            if (session) {
                checkAccess();
            }
        });

        window.addEventListener("offline", () => {
            if (session) {
                setState({ access: "offline" });
            }
        });
    }

    start();

    window.Court94Auth = Object.freeze({
        isAvailable: () => Boolean(config),
        getState: publicState,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        signIn,
        signOut,
        confirmSwitch,
        cancelSwitch,
        recheck: () => (session ? checkAccess() : Promise.resolve()),
        // For future cloud features: true only for a signed-in, approved
        // (beta/active) account whose status was confirmed online.
        canUseCloud: () => state.phase === "signed-in" && state.access === "allowed"
    });
})();
