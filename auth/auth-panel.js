// Court94 account sign-in card (draws what auth-core.js reports).
//
// Reusable: any page on this site that loads auth-config.js, auth-core.js,
// auth-panel.css and this file gets a working card in every element marked
//     <div data-court94-auth-panel hidden></div>
// The element stays hidden while sign-in is switched off (auth-config.js empty).
// Optional: data-court94-auth-recheck="<CSS selector>" re-checks the account
// when that button is pressed (the tracker uses its Settings button).
//
// When switched on in auth-config.js, the card also offers "Create an account"
// and "Forgot password?". Results of opening an email link (account confirmed,
// link expired, set a new password) appear in a small window over the page,
// because the card itself may be on a screen the coach isn't looking at.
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

    const BUSY_LABEL = {
        "signing-up": "Creating account…",
        "sending-reset": "Sending…",
        resending: "Sending…",
        "saving-password": "Saving…"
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
        element.dataset.label = label;
        return element;
    }

    // A text-style button (for "Forgot password?", "Create an account", "Back").
    function linkButton(label) {
        const element = make("button", "c94a-link", label);
        element.type = "button";
        return element;
    }

    function setBusy(element, busy, busyLabel) {
        element.disabled = busy;
        element.classList.toggle("c94a-busy", busy);
        element.querySelector(".c94a-buttonLabel").textContent = busy ? busyLabel : element.dataset.label;
    }

    function field(labelText, input, hint) {
        const label = make("label", "c94a-field");
        label.append(make("span", "c94a-fieldLabel", labelText), input);

        if (hint) {
            label.append(make("span", "c94a-hint", hint));
        }

        return label;
    }

    function emailInput(autocomplete = "username") {
        const input = make("input", "c94a-input");
        Object.assign(input, { type: "email", name: "email", autocomplete, inputMode: "email", spellcheck: false });
        input.setAttribute("autocapitalize", "none");
        input.setAttribute("autocorrect", "off");
        return input;
    }

    function passwordInput(name, autocomplete) {
        const input = make("input", "c94a-input");
        Object.assign(input, { type: "password", name, autocomplete });

        if (autocomplete === "new-password") {
            // Tells Safari's "Strong Password" suggestion to follow Court94's rules.
            input.setAttribute("passwordrules", "minlength: 8; maxlength: 64; required: lower; required: upper; required: digit; required: [-!#?@];");
        }

        return input;
    }

    // ---------- Email-link results and "set a new password" (one per page) ----------

    let overlayMade = false;

    function makeOverlay(auth) {
        if (overlayMade || !document.body) {
            return;
        }

        overlayMade = true;

        const overlay = make("div", "c94a-overlay");
        overlay.hidden = true;
        const box = make("div", "c94a-panel c94a-dialog");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-modal", "true");
        box.setAttribute("aria-labelledby", "c94aDialogTitle");

        const title = make("h2", "c94a-title");
        title.id = "c94aDialogTitle";
        const text = make("p", "c94a-dialogText");

        // Set a new password
        const form = make("form", "c94a-form c94a-resetForm");
        form.noValidate = true;
        const who = make("p", "c94a-note");
        // A hidden username field lets password managers save the new password
        // for the right account.
        const user = make("input");
        Object.assign(user, { type: "email", name: "username", autocomplete: "username", hidden: true, readOnly: true, tabIndex: -1 });
        const newPassword = passwordInput("new-password", "new-password");
        const confirmPassword = passwordInput("confirm-password", "new-password");
        const save = button("c94a-primary", "Save New Password", "submit");
        const cancel = linkButton("Cancel");
        form.append(
            who,
            user,
            field("New password", newPassword, auth.passwordRules),
            field("Confirm new password", confirmPassword),
            save,
            cancel
        );

        const message = make("p", "c94a-message");
        message.setAttribute("role", "status");
        message.setAttribute("aria-live", "polite");

        const ok = button("c94a-primary", "OK");
        box.append(title, text, form, message, ok);
        overlay.append(box);
        document.body.append(overlay);

        let wasOpen = false;

        function render(current) {
            const recovery = current.recovery;
            const notice = current.notice;
            const open = Boolean(recovery || notice);
            overlay.hidden = !open;
            form.hidden = !recovery;
            ok.hidden = Boolean(recovery) || !notice;

            if (recovery) {
                title.textContent = "Set a new password";
                text.textContent = "Choose a new password for your Court94 account. Teams and games on this device are unchanged.";
                who.textContent = recovery.email ? `Account: ${recovery.email}` : "Account: checking…";
                user.value = recovery.email || "";
                message.textContent = current.message || "";
                message.dataset.kind = current.messageKind || "";
                const busy = current.busy === "saving-password";
                newPassword.disabled = busy;
                confirmPassword.disabled = busy;
                cancel.disabled = busy;
                setBusy(save, busy, BUSY_LABEL["saving-password"]);
            } else if (notice) {
                title.textContent = notice.title;
                text.textContent = notice.text;
                box.dataset.kind = notice.kind;
                message.textContent = "";
            }

            if (open && !wasOpen) {
                (recovery ? newPassword : ok).focus();
            }

            wasOpen = open;
        }

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const result = await auth.setNewPassword(newPassword.value, confirmPassword.value);

            if (result.ok) {
                newPassword.value = "";
                confirmPassword.value = "";
            }
        });

        cancel.addEventListener("click", () => {
            newPassword.value = "";
            confirmPassword.value = "";
            auth.cancelRecovery();
        });

        ok.addEventListener("click", () => auth.dismissNotice());

        auth.subscribe(render);
        render(auth.getState());
    }

    // ---------- The card ----------

    function mount(container) {
        const auth = window.Court94Auth;

        if (!container || !auth || !auth.isAvailable() || container.dataset.c94aMounted === "yes") {
            return;
        }

        const features = auth.features ? auth.features() : { signUp: false, passwordReset: false };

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

        // Sign in
        const form = make("form", "c94a-form");
        form.noValidate = true;

        const email = emailInput();
        const password = passwordInput("password", "current-password");

        const signInButton = button("c94a-primary", "Sign In", "submit");
        const resendButton = linkButton("Send the confirmation email again");
        resendButton.classList.add("c94a-resend");
        const forgotButton = linkButton("Forgot password?");
        const createButton = linkButton("Create an account");
        const fine = make("p", "c94a-fine");

        if (!features.signUp && !features.passwordReset) {
            fine.textContent = "Court94 accounts are by invitation during the beta. Forgot your password? Contact Court94.";
            form.append(field("Email", email), field("Password", password), signInButton, fine);
        } else {
            const links = make("div", "c94a-links");

            if (features.passwordReset) {
                links.append(forgotButton);
            }

            if (features.signUp) {
                links.append(createButton);
            }

            fine.textContent = features.signUp
                ? "New to Court94? Create a free account with your email address."
                : "Court94 accounts are by invitation during the beta.";
            form.append(field("Email", email), field("Password", password), signInButton, resendButton, links, fine);
        }

        // Create an account
        const signUpForm = make("form", "c94a-form");
        signUpForm.noValidate = true;
        const signUpEmail = emailInput("email");
        const signUpPassword = passwordInput("new-password", "new-password");
        const signUpConfirm = passwordInput("confirm-password", "new-password");
        const signUpButton = button("c94a-primary", "Create Account", "submit");
        const signUpBack = linkButton("Back to Sign In");
        signUpForm.append(
            make("h4", "c94a-subtitle", "Create an account"),
            field("Email", signUpEmail),
            field("Password", signUpPassword, auth.passwordRules),
            field("Confirm password", signUpConfirm),
            make("p", "c94a-fine c94a-fineTop", "We'll email you a link to confirm your address. Your account is ready once you open it."),
            signUpButton,
            signUpBack
        );

        // Forgot password
        const forgotForm = make("form", "c94a-form");
        forgotForm.noValidate = true;
        const forgotEmail = emailInput();
        const forgotButtonSend = button("c94a-primary", "Email Me a Reset Link", "submit");
        const forgotBack = linkButton("Back to Sign In");
        forgotForm.append(
            make("h4", "c94a-subtitle", "Reset your password"),
            make("p", "c94a-fine c94a-fineTop", "Enter the email address you use for Court94. We'll send a link to choose a new password."),
            field("Email", forgotEmail),
            forgotButtonSend,
            forgotBack
        );

        // An email was sent
        const sent = make("div", "c94a-sent");
        const sentTitle = make("h4", "c94a-subtitle");
        const sentText = make("p", "c94a-note");
        const sentResend = button("c94a-plain", "Send Again");
        const sentBack = linkButton("Back to Sign In");
        sent.append(sentTitle, sentText, sentResend, sentBack);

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

        // Switched off = exactly the card as before (the extra forms aren't added).
        container.append(
            title,
            intro,
            form,
            ...(features.signUp ? [signUpForm] : []),
            ...(features.passwordReset ? [forgotForm] : []),
            ...(features.signUp || features.passwordReset ? [sent] : []),
            confirm,
            signedIn,
            message
        );

        // Which signed-out view this card shows: "signin" | "signup" | "forgot" | "sent"
        let view = "signin";
        let sentKind = "";
        let sentTo = "";

        function show(next, focus) {
            view = next;
            auth.clearMessage();
            render(auth.getState());

            if (focus) {
                focus.focus();
            }
        }

        function render(current) {
            const phase = current.phase;
            const signingIn = phase === "signing-in";
            const signedOut = phase === "signed-out" || signingIn;
            const busy = current.busy;

            form.hidden = !(signedOut && view === "signin");
            signUpForm.hidden = !(signedOut && view === "signup");
            forgotForm.hidden = !(signedOut && view === "forgot");
            sent.hidden = !(signedOut && view === "sent");
            confirm.hidden = phase !== "confirm-switch";
            signedIn.hidden = phase !== "signed-in";

            email.disabled = signingIn;
            password.disabled = signingIn;
            signInButton.disabled = signingIn || Boolean(busy);
            signInButton.classList.toggle("c94a-busy", signingIn);
            signInButton.querySelector(".c94a-buttonLabel").textContent = signingIn ? "Signing in…" : "Sign In";
            resendButton.hidden = !current.resendEmail;
            resendButton.disabled = Boolean(busy);
            forgotButton.disabled = signingIn;
            createButton.disabled = signingIn;

            const signingUp = busy === "signing-up";
            signUpEmail.disabled = signingUp;
            signUpPassword.disabled = signingUp;
            signUpConfirm.disabled = signingUp;
            signUpBack.disabled = signingUp;
            setBusy(signUpButton, signingUp, BUSY_LABEL["signing-up"]);

            const sendingReset = busy === "sending-reset";
            forgotEmail.disabled = sendingReset;
            forgotBack.disabled = sendingReset;
            setBusy(forgotButtonSend, sendingReset, BUSY_LABEL["sending-reset"]);

            sentTitle.textContent = sentKind === "signup" ? "Check your email" : "Check your email";
            sentText.textContent = sentKind === "signup"
                ? `We sent a confirmation link to ${sentTo}. Open it on any device, then come back here and sign in. It can take a few minutes; check spam or junk too.`
                : `If there's a Court94 account for ${sentTo}, we've sent a link to choose a new password. The link works once and expires after a while. Check spam or junk too.`;
            setBusy(sentResend, busy === "resending" || busy === "sending-reset", "Sending…");
            sentBack.disabled = Boolean(busy);

            container.setAttribute("aria-busy", signingIn || busy ? "true" : "false");

            confirmText.textContent = `This device was last signed in with a different Court94 account (${current.previousHint}). Continue with this account?`;

            who.textContent = current.account ? current.account.email : "";
            access.textContent = ACCESS_TEXT[current.access] || "";
            access.classList.toggle("c94a-checking", current.access === "checking");
            access.dataset.access = current.access;

            // The set-new-password window shows its own messages.
            const inWindow = Boolean(current.recovery);
            message.textContent = inWindow ? "" : current.message || "";
            message.dataset.kind = inWindow ? "" : current.messageKind || "";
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

        resendButton.addEventListener("click", () => auth.resendConfirmation(auth.getState().resendEmail));

        forgotButton.addEventListener("click", () => {
            forgotEmail.value = email.value.trim();
            show("forgot", forgotEmail);
        });

        createButton.addEventListener("click", () => {
            signUpEmail.value = email.value.trim();
            show("signup", signUpEmail);
        });

        [signUpBack, forgotBack, sentBack].forEach((back) => back.addEventListener("click", () => show("signin", email)));

        signUpForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            const result = await auth.signUp(signUpEmail.value, signUpPassword.value, signUpConfirm.value);

            if (result.ok) {
                signUpPassword.value = "";
                signUpConfirm.value = "";

                if (result.sent) {
                    sentKind = "signup";
                    sentTo = result.email;
                    email.value = result.email;
                    show("sent", sentBack);
                } else {
                    email.value = signUpEmail.value.trim();
                    view = "signin";
                    render(auth.getState());
                }
            }
        });

        forgotForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            const result = await auth.requestPasswordReset(forgotEmail.value);

            if (result.ok) {
                sentKind = "reset";
                sentTo = result.email;
                email.value = result.email;
                show("sent", sentBack);
            }
        });

        sentResend.addEventListener("click", async () => {
            const result = sentKind === "signup"
                ? await auth.resendConfirmation(sentTo)
                : await auth.requestPasswordReset(sentTo);

            if (result.ok && sentKind === "reset") {
                render(auth.getState());
            }
        });

        continueButton.addEventListener("click", () => {
            email.value = "";
            auth.confirmSwitch();
        });
        cancelButton.addEventListener("click", () => auth.cancelSwitch());
        signOutButton.addEventListener("click", () => {
            view = "signin";
            auth.signOut();
        });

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
        makeOverlay(auth);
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
