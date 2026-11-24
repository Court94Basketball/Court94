// Court94 account sign-in: settings.
//
// Sign-in stays switched OFF (no Account card, no network requests) while
// either value below is empty. Fill both in only with the owner's approval.
//
// Only browser-safe values belong here:
//   supabaseUrl    - the project address, https://<project-ref>.supabase.co
//   publishableKey - the PUBLISHABLE key (sb_publishable_...), which is meant
//                    to be public. Never a secret key, service-role key or
//                    database password: auth-core.js refuses those anyway.
//
// Optional (off unless set to true; each needs Supabase set up first):
//   allowSignUp        - shows "Create an account" (Supabase: sign-ups ON,
//                        "Confirm email" ON, email sending set up)
//   allowPasswordReset - shows "Forgot password?" (Supabase: email sending
//                        set up, this site in the Redirect URLs list)
//
// A page may set window.COURT94_AUTH_CONFIG before this file loads (tests do);
// in that case the values here are not used.
window.COURT94_AUTH_CONFIG = window.COURT94_AUTH_CONFIG || {
    supabaseUrl: "",
    publishableKey: "",
    allowSignUp: false,
    allowPasswordReset: false
};
