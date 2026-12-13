`inf:integrations:sign-in` and `inf:integrations:client` take an optional third part, `{ id }` or `{ another: true }`, naming which Google account's row the sign-in or the kept client is for: `id` signs that row in again, and `another` adds a row for another Google account beside those there.
Rows of Google accounts added beside the first carry ids `google-2`, `google-3` and on, with the same row shape as the first.
A view's `ThisMac` says `googleAccounts` when its home lists this change, and only then offers another Google account or sends the part.
An older home refuses a request with the part as malformed, so a window whose home does not list this change sends none; a request without it acts on the first Google account's row as before.
