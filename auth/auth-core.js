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
//   When switched on in auth-config.js it can also create an account (the coach
//   confirms it from an email) and reset a forgotten password (from an email).
// - Tokens never go into URLs, the console or messages on screen. Supabase's
//   email links bring a one-time sign-in in the address (#access_token=...);
//   it is removed from the address bar and history at once and never stored.
//   A confirmation link never signs anyone in (so a link someone else made
//   can't put this device into their account); a password-reset link's
//   sign-in is held in memory only, to set the new password, then ended.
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
    const PASSWORD_MIN = 8;          // characters (Supabase counts characters, not bytes, here)
    const PASSWORD_MAX_BYTES = 72;   // Supabase's limit is 72 BYTES: emoji/accented letters use 2-4 each
    // Supabase "lowercase, uppercase letters, digits and symbols": at least one of each.
    // These are the symbols Supabase counts (its documented list, minus the
    // backslash, so Court94 never accepts a password Supabase might refuse).
    // A space, an accented letter or an emoji is allowed but is not a "symbol".
    const PASSWORD_SYMBOLS = "!@#$%^&*()_+-=[]{};':\"|<>?,./`~";
    const PASSWORD_RULES = `At least ${PASSWORD_MIN} characters, with an uppercase letter, a lowercase letter, a number and a symbol (such as ! ? # or -).`;

    // phase:  "off" (not set up) | "signed-out" | "signing-in" | "confirm-switch" | "signed-in"
    // access: "none" | "checking" | "allowed" | "pending" | "offline" | "unknown"
    // busy:   "" | "signing-up" | "sending-reset" | "resending" | "saving-password"
    // notice: null | { kind, title, text } - the result of opening an email link
    // recovery: null | { email } - a password-reset link was opened: set a new password
    // resendEmail: the address that couldn't sign in because it isn't confirmed yet
    let state = {
        phase: "off",
        account: null,
        access: "none",
        message: "",
        messageKind: "",
        previousHint: "",
        busy: "",
        notice: null,
        recovery: null,
        resendEmail: ""
    };
    let config = null;
    let session = null;
    let pendingSession = null;
    let recoveryToken = null;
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

        return {
            url,
            key,
            // Off unless switched on in auth-config.js (needs Supabase sign-ups
            // and email sending set up first).
            signUp: raw.allowSignUp === true,
            passwordReset: raw.allowPasswordReset === true
        };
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
            previousHint: state.previousHint,
            busy: state.busy,
            notice: state.notice ? { ...state.notice } : null,
            recovery: state.recovery ? { ...state.recovery } : null,
            resendEmail: state.resendEmail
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
            return config && config.signUp
                ? "Confirm your email address first: open the link in the email we sent you, then sign in."
                : "This account hasn't been confirmed yet. Contact Court94.";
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

        if (state.phase !== "signed-out" || state.busy) {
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
        setState({ phase: "signing-in", message: "", messageKind: "", resendEmail: "" });

        const answer = await request("POST", "/auth/v1/token?grant_type=password", {
            body: { email: address, password }
        });

        if (myGeneration !== generation) {
            return { ok: false };
        }

        const value = answer.status === 200 ? sessionFromAnswer(answer.json) : null;

        if (!value) {
            const notConfirmed = Boolean(answer.json && answer.json.error_code === "email_not_confirmed");
            setState({
                phase: "signed-out",
                message: signInError(answer),
                messageKind: "error",
                resendEmail: notConfirmed && config.signUp ? address : ""
            });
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

    // ---------- Creating an account, forgotten password ----------

    function checkEmail(address) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
            setState({ message: address ? "That email address doesn't look right." : "Enter your email address.", messageKind: "error" });
            return false;
        }

        return true;
    }

    function passwordBytes(value) {
        return new TextEncoder().encode(value).length;
    }

    function joinList(items) {
        return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0];
    }

    // The same rules Supabase is set to enforce (Authentication > Sign In / Providers >
    // Email: minimum 8 characters; lowercase, uppercase, digits and symbols;
    // Supabase's fixed maximum of 72 bytes).
    function passwordProblem(password, confirmPassword) {
        const value = String(password || "");

        if (Array.from(value).length < PASSWORD_MIN) {
            return `Use at least ${PASSWORD_MIN} characters for the password.`;
        }

        if (passwordBytes(value) > PASSWORD_MAX_BYTES) {
            return "That password is too long. Use 72 characters or fewer (emoji and accented letters count as 2 to 4).";
        }

        const missing = [];

        if (!/[A-Z]/.test(value)) {
            missing.push("an uppercase letter");
        }

        if (!/[a-z]/.test(value)) {
            missing.push("a lowercase letter");
        }

        if (!/[0-9]/.test(value)) {
            missing.push("a number");
        }

        if (!Array.from(value).some((character) => PASSWORD_SYMBOLS.includes(character))) {
            missing.push("a symbol (such as ! ? # or -)");
        }

        if (missing.length) {
            return `Add ${joinList(missing)} to the password.`;
        }

        if (value !== String(confirmPassword || "")) {
            return "The two passwords don't match.";
        }

        return "";
    }

    // Where the email link should bring the coach back to: this same page
    // (the tracker, or a landing page) without any #... or ?... part.
    function returnAddress() {
        return encodeURIComponent(window.location.origin + window.location.pathname);
    }

    function emailError(answer, what) {
        const code = answer.json && (answer.json.error_code || answer.json.error);

        if (answer.status === 0) {
            return isOffline()
                ? `You're offline. ${what} when you have internet. Court94 keeps working on this device.`
                : "Court94 couldn't reach the account service. Check the internet connection and try again.";
        }

        if (code === "signup_disabled") {
            return "New accounts can't be created right now. Contact Court94.";
        }

        if (code === "weak_password") {
            const reasons = answer.json && answer.json.weak_password && Array.isArray(answer.json.weak_password.reasons)
                ? answer.json.weak_password.reasons
                : [];

            if (reasons.includes("pwned")) {
                return "That password has appeared in a data leak elsewhere. Choose a different one.";
            }

            return `Choose a stronger password. ${PASSWORD_RULES}`;
        }

        // Supabase answers "validation_failed" both for a bad email address and
        // for a password over 72 bytes; its message says which.
        if (code === "validation_failed" && /password/i.test(String(answer.json.msg || answer.json.message || ""))) {
            return "That password is too long. Use 72 characters or fewer (emoji and accented letters count as 2 to 4).";
        }

        if (code === "email_address_invalid" || code === "validation_failed") {
            return "That email address can't be used. Check it and try again.";
        }

        if (code === "email_address_not_authorized") {
            return "Court94 can't send email to that address yet. Contact Court94.";
        }

        if (code === "user_already_exists" || code === "email_exists") {
            return "There may already be an account with this email. Try signing in, or reset the password.";
        }

        if (answer.status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
            return "Too many emails were requested. Wait a few minutes and try again.";
        }

        if (answer.status >= 500) {
            return "The account service isn't available right now. Try again later. Court94 keeps working on this device.";
        }

        return `That didn't work (error ${answer.status}). Try again.`;
    }

    async function signUp(email, password, confirmPassword) {
        if (!config || !config.signUp || state.phase !== "signed-out" || state.busy) {
            return { ok: false };
        }

        const address = String(email || "").trim();

        if (!checkEmail(address)) {
            return { ok: false };
        }

        const problem = passwordProblem(password, confirmPassword);

        if (problem) {
            setState({ message: problem, messageKind: "error" });
            return { ok: false };
        }

        if (isOffline()) {
            setState({ message: emailError({ status: 0 }, "Create the account"), messageKind: "error" });
            return { ok: false };
        }

        setState({ busy: "signing-up", message: "", messageKind: "", resendEmail: "" });
        const answer = await request("POST", `/auth/v1/signup?redirect_to=${returnAddress()}`, {
            body: { email: address, password: String(password) }
        });
        setState({ busy: "" });

        if (answer.status !== 200) {
            setState({ message: emailError(answer, "Create the account"), messageKind: "error" });
            return { ok: false };
        }

        // Supabase is set to require email confirmation, so no sign-in comes
        // back. If one does (confirmation switched off by mistake), it is not
        // used here: the coach signs in normally.
        if (answer.json && typeof answer.json.access_token === "string") {
            request("POST", "/auth/v1/logout?scope=local", { token: answer.json.access_token });
            setState({ message: "Account created. Sign in to continue.", messageKind: "ok" });
            return { ok: true, sent: false };
        }

        return { ok: true, sent: true, email: address };
    }

    async function resendConfirmation(email) {
        if (!config || !config.signUp || state.busy) {
            return { ok: false };
        }

        const address = String(email || "").trim();

        if (!checkEmail(address)) {
            return { ok: false };
        }

        setState({ busy: "resending", message: "", messageKind: "" });
        const answer = await request("POST", `/auth/v1/resend?redirect_to=${returnAddress()}`, {
            body: { type: "signup", email: address }
        });
        setState({ busy: "" });

        if (answer.status !== 200) {
            setState({ message: emailError(answer, "Ask for the email again"), messageKind: "error" });
            return { ok: false };
        }

        setState({ message: `If ${address} is waiting to be confirmed, a new confirmation email is on its way.`, messageKind: "ok", resendEmail: "" });
        return { ok: true };
    }

    async function requestPasswordReset(email) {
        if (!config || !config.passwordReset || state.busy) {
            return { ok: false };
        }

        const address = String(email || "").trim();

        if (!checkEmail(address)) {
            return { ok: false };
        }

        if (isOffline()) {
            setState({ message: emailError({ status: 0 }, "Ask for the reset email"), messageKind: "error" });
            return { ok: false };
        }

        setState({ busy: "sending-reset", message: "", messageKind: "" });
        const answer = await request("POST", `/auth/v1/recover?redirect_to=${returnAddress()}`, {
            body: { email: address }
        });
        setState({ busy: "" });

        if (answer.status !== 200) {
            setState({ message: emailError(answer, "Ask for the reset email"), messageKind: "error" });
            return { ok: false };
        }

        // Same answer whether or not the account exists (Supabase does the same).
        return { ok: true, sent: true, email: address };
    }

    // ---------- Coming back from an email link ----------

    const EXPIRED_LINK = {
        kind: "warn",
        title: "This link has expired",
        text: "Email links work once and only for a limited time. Open Settings > Court94 Account to ask for a new one."
    };

    // Reads and REMOVES what Supabase put in the address. Only Supabase's own
    // names are taken; anything else in the address is left as it was.
    function takeEmailLink() {
        const found = {};
        let hashParams = null;

        try {
            const hash = window.location.hash.replace(/^#/, "");
            hashParams = hash ? new URLSearchParams(hash) : null;
        } catch (error) {
            hashParams = null;
        }

        const hashIsSupabase = Boolean(hashParams && (hashParams.has("access_token") || hashParams.has("error_code") || hashParams.has("error_description")));
        const query = new URLSearchParams(window.location.search);
        const queryIsSupabase = query.has("error_code") || query.has("error_description");

        if (!hashIsSupabase && !queryIsSupabase) {
            return null;
        }

        const from = hashIsSupabase ? hashParams : query;
        ["access_token", "refresh_token", "type", "error", "error_code"].forEach((name) => {
            found[name] = from.get(name) || "";
        });

        ["error", "error_code", "error_description", "sb"].forEach((name) => query.delete(name));
        const rest = query.toString();

        try {
            window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : ""));
        } catch (error) {
            // Older browsers: the page still works; the link can't be used twice.
        }

        return found;
    }

    async function handleEmailLink(link) {
        if (link.error || link.error_code) {
            setState({
                notice: link.error_code === "otp_expired"
                    ? EXPIRED_LINK
                    : { kind: "error", title: "This link didn't work", text: "Open Settings > Court94 Account to try again or ask for a new email." }
            });
            return;
        }

        if (!link.access_token) {
            return;
        }

        if (link.type === "recovery" && config.passwordReset) {
            recoveryToken = link.access_token;
            setState({ recovery: { email: "" }, notice: null });
            const answer = await request("GET", "/auth/v1/user", { token: recoveryToken });

            if (recoveryToken !== link.access_token) {
                return;
            }

            if (answer.status === 200 && answer.json && typeof answer.json.email === "string") {
                setState({ recovery: { email: answer.json.email } });
            } else if (answer.status === 401 || answer.status === 403) {
                recoveryToken = null;
                setState({ recovery: null, notice: EXPIRED_LINK });
            }

            return;
        }

        // Confirmation (or any other link): never signs in here.
        request("POST", "/auth/v1/logout?scope=local", { token: link.access_token });

        if (link.type === "signup" || link.type === "email") {
            setState({
                notice: {
                    kind: "ok",
                    title: "Email confirmed",
                    text: "Your Court94 account is ready. If you use Court94 from your iPad Home Screen, close this page, "
                        + "open Court94 from the Home Screen and sign in there from Settings > Court94 Account. "
                        + "Otherwise, sign in here from Settings > Court94 Account. Your teams and games are not affected."
                }
            });
        } else {
            setState({ notice: { kind: "ok", title: "Done", text: "The email link was used. Sign in from Settings > Court94 Account if you need to." } });
        }
    }

    function dismissNotice() {
        if (state.notice) {
            setState({ notice: null });
        }
    }

    async function setNewPassword(password, confirmPassword) {
        if (!state.recovery || !recoveryToken || state.busy) {
            return { ok: false };
        }

        const problem = passwordProblem(password, confirmPassword);

        if (problem) {
            setState({ message: problem, messageKind: "error" });
            return { ok: false };
        }

        const token = recoveryToken;
        setState({ busy: "saving-password", message: "", messageKind: "" });
        const answer = await request("PUT", "/auth/v1/user", { token, body: { password: String(password) } });
        setState({ busy: "" });

        if (token !== recoveryToken) {
            return { ok: false };
        }

        const code = answer.json && (answer.json.error_code || answer.json.error);

        if (answer.status === 200) {
            recoveryToken = null;
            request("POST", "/auth/v1/logout?scope=local", { token });
            setState({
                recovery: null,
                message: "",
                messageKind: "",
                notice: {
                    kind: "ok",
                    title: "Password changed",
                    text: "Sign in with your new password from Settings > Court94 Account. If you use Court94 from your "
                        + "iPad Home Screen, close this page and sign in there."
                }
            });
            return { ok: true };
        }

        if (answer.status === 401 || answer.status === 403) {
            recoveryToken = null;
            setState({ recovery: null, message: "", messageKind: "", notice: EXPIRED_LINK });
            return { ok: false };
        }

        if (code === "same_password") {
            setState({ message: "Choose a password that's different from your old one.", messageKind: "error" });
            return { ok: false };
        }

        setState({ message: emailError(answer, "Save the new password"), messageKind: "error" });
        return { ok: false };
    }

    function cancelRecovery() {
        if (!state.recovery) {
            return;
        }

        const token = recoveryToken;
        recoveryToken = null;
        setState({ recovery: null, message: "", messageKind: "" });

        if (token) {
            request("POST", "/auth/v1/logout?scope=local", { token });
        }
    }

    function clearMessage() {
        if (state.message || state.resendEmail) {
            setState({ message: "", messageKind: "", resendEmail: "" });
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

        // First, before anything else: take Supabase's one-time sign-in (or
        // error) out of the address bar.
        const link = takeEmailLink();

        if (link) {
            handleEmailLink(link);
        }

        const stored = readStoredSession();

        if (stored) {
            session = stored;
            // Merge, don't replace: an email link opened just above may have
            // set a message ("This link has expired", "Email confirmed") or
            // the "Set a new password" window; it must survive the sign-in.
            state = { ...state, ...signedInState(stored) };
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
        features: () => ({ signUp: Boolean(config && config.signUp), passwordReset: Boolean(config && config.passwordReset) }),
        passwordRules: PASSWORD_RULES,
        getState: publicState,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        signIn,
        signOut,
        confirmSwitch,
        cancelSwitch,
        signUp,
        resendConfirmation,
        requestPasswordReset,
        setNewPassword,
        cancelRecovery,
        dismissNotice,
        clearMessage,
        recheck: () => (session ? checkAccess() : Promise.resolve()),
        // For future cloud features: true only for a signed-in, approved
        // (beta/active) account whose status was confirmed online.
        canUseCloud: () => state.phase === "signed-in" && state.access === "allowed"
    });
})();
