// Court94 account sign-in card (draws what auth-core.js reports).
//
// Reusable: any page on this site that loads auth-config.js, auth-core.js,
// auth-panel.css and this file gets a working card in every element marked
//     <div data-court94-auth-panel hidden></div>
// The element stays hidden while sign-in is switched off (auth-config.js empty).
// Optional: data-court94-auth-recheck="<CSS selector>" re-checks the account
// when that button is pressed (the tracker uses its Settings button).
//
// All text is set with textContent, never as HTML.
(function () {
    "use strict";

    const ACCESS_TEXT = {
        checking: "Checking…",
        allowed: "Approved for the beta",
        pending: "Waiting for approval. Cloud features stay off until Court94 approves this account.",
        offline: "Offline. It will be checked when you're back online.",
        unknown: "Couldn't be checked right now. Court94 will try again.",
        none: ""
    };

    function make(tag, className, text) {
        const element = document.createElement(tag);

        if (className) {
            element.className = className;
        }

        if (text !== undefined) {
            element.textContent = text;
        }

        return element;
    }

    function button(className, label, type = "button") {
        const element = make("button", `c94a-button ${className}`);
        element.type = type;
        element.append(make("span", "c94a-spinner"), make("span", "c94a-buttonLabel", label));
        element.querySelector(".c94a-spinner").setAttribute("aria-hidden", "true");
        return element;
    }

    function field(labelText, input) {
        const label = make("label", "c94a-field");
        label.append(make("span", "c94a-fieldLabel", labelText), input);
        return label;
    }

    function mount(container) {
        const auth = window.Court94Auth;

        if (!container || !auth || !auth.isAvailable() || container.dataset.c94aMounted === "yes") {
            return;
        }

        container.dataset.c94aMounted = "yes";
        container.classList.add("c94a-panel");
        container.replaceChildren();

        const title = make("h3", "c94a-title", "Court94 Account ");
        title.append(make("span", "c94a-badge", "Beta"));

        const intro = make(
            "p",
            "c94a-intro",
            "Signing in is optional. Your teams and games are saved on this device either way, and signing in or out never changes them."
        );

        // Signed out / signing in
        const form = make("form", "c94a-form");
        form.noValidate = true;

        const email = make("input", "c94a-input");
        Object.assign(email, { type: "email", name: "email", autocomplete: "username", inputMode: "email", spellcheck: false });
        email.setAttribute("autocapitalize", "none");
        email.setAttribute("autocorrect", "off");

        const password = make("input", "c94a-input");
        Object.assign(password, { type: "password", name: "password", autocomplete: "current-password" });

        const signInButton = button("c94a-primary", "Sign In", "submit");
        const fine = make(
            "p",
            "c94a-fine",
            "Court94 accounts are by invitation during the beta. Forgot your password? Contact Court94."
        );
        form.append(field("Email", email), field("Password", password), signInButton, fine);

        // Shared device: a different account signed in here before
        const confirm = make("div", "c94a-confirm");
        const confirmText = make("p", "c94a-confirmText");
        const confirmNote = make(
            "p",
            "c94a-note",
            "Teams and games on this device stay on this device. They aren't linked to either account, and nothing is uploaded."
        );
        const confirmActions = make("div", "c94a-actions");
        const continueButton = button("c94a-primary", "Continue");
        const cancelButton = button("c94a-plain", "Cancel");
        confirmActions.append(continueButton, cancelButton);
        confirm.append(confirmText, confirmNote, confirmActions);

        // Signed in
        const signedIn = make("div", "c94a-signedIn");
        const info = make("dl", "c94a-info");
        const who = make("dd", "c94a-who");
        const access = make("dd", "c94a-access");
        info.append(make("dt", "", "Signed in as"), who, make("dt", "", "Account"), access);
        const local = make(
            "p",
            "c94a-note",
            "Teams and games on this device are stored only on this device. They aren't linked to this account or uploaded."
        );
        const signOutButton = button("c94a-secondary", "Sign Out");
        signedIn.append(info, local, signOutButton);

        const message = make("p", "c94a-message");
        message.setAttribute("role", "status");
        message.setAttribute("aria-live", "polite");

        container.append(title, intro, form, confirm, signedIn, message);

        function render(current) {
            const phase = current.phase;
            const busy = phase === "signing-in";

            form.hidden = !(phase === "signed-out" || busy);
            confirm.hidden = phase !== "confirm-switch";
            signedIn.hidden = phase !== "signed-in";

            email.disabled = busy;
            password.disabled = busy;
            signInButton.disabled = busy;
            signInButton.classList.toggle("c94a-busy", busy);
            signInButton.querySelector(".c94a-buttonLabel").textContent = busy ? "Signing in…" : "Sign In";
            container.setAttribute("aria-busy", busy ? "true" : "false");

            confirmText.textContent = `This device was last signed in with a different Court94 account (${current.previousHint}). Continue with this account?`;

            who.textContent = current.account ? current.account.email : "";
            access.textContent = ACCESS_TEXT[current.access] || "";
            access.classList.toggle("c94a-checking", current.access === "checking");
            access.dataset.access = current.access;

            message.textContent = current.message || "";
            message.dataset.kind = current.messageKind || "";
        }

        form.addEventListener("submit", async (event) => {
            event.preventDefault();

            if (auth.getState().phase !== "signed-out") {
                return;
            }

            const typed = password.value;
            const result = await auth.signIn(email.value, typed);
            password.value = "";

            if (result.ok) {
                email.value = "";
            } else if (auth.getState().phase === "signed-out") {
                (email.value.trim() ? password : email).focus();
            }
        });

        continueButton.addEventListener("click", () => {
            email.value = "";
            auth.confirmSwitch();
        });
        cancelButton.addEventListener("click", () => auth.cancelSwitch());
        signOutButton.addEventListener("click", () => auth.signOut());

        const recheckSelector = container.dataset.court94AuthRecheck;

        if (recheckSelector) {
            document.querySelector(recheckSelector)?.addEventListener("click", () => auth.recheck());
        }

        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
                auth.recheck();
            }
        });

        auth.subscribe(render);
        render(auth.getState());
        container.hidden = false;
    }

    function mountAll() {
        document.querySelectorAll("[data-court94-auth-panel]").forEach(mount);
    }

    window.Court94AuthPanel = Object.freeze({ mount, mountAll });

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mountAll);
    } else {
        mountAll();
    }
})();
