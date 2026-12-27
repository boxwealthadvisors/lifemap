# Privacy Notice Google sign-in review

Amit approved this wording and version on 2026-12-27.

Live/working notice: `v1.2-2026-12-27`

Existing password users are not forced to re-consent at sign-in. Connecting Google shows this notice and requires explicit consent. The server records `consent_version` and `consent_at` when Google is linked.

## Approved changes from `v1.1-2026-11-18`

- Collect Google’s LifeMap account identifier, name and email when the user chooses Google sign-in.
- Account creation, including Google, asks the user to confirm they are 18 or older and to consent to the notice version shown.
- Connecting Google to an existing account shows the current notice and requires explicit consent; the server records that version.
- Keep the Google identifier and connected email while the connection is active; disconnect on unlink, email change or account closure; restore leaves Google disconnected.
- Security text covers optional Google sign-in, linking, unlinking, password reset for Google-only accounts, and Gmail/Workspace signup.

The draft banner has been removed. Counsel review of the working notice remains pending, as with earlier versions.
