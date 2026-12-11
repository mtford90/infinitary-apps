# 1Password

Use `infinitary-secrets-axi bring-1password --help`.
Use the exact `op://vault/item/field` or `op://vault/item/section/field` reference the captain supplied or explicitly named, and a short label for each field; never ask for, paste or read its value.
When you need a reference the captain has not named, ask for **Copy Secret Reference** in 1Password, not **Copy Password**.
Do not enumerate the vault or run `op` yourself.

```sh
infinitary-secrets-axi bring-1password --id staging-keys --reason 'Use the selected keys for the staging deploy' --fields '[{"reference":"op://Staging/Deploy/password","name":"Deploy key","place":"Staging"},{"reference":"op://Staging/Database/password","name":"Database password","place":"Staging"}]'
```

Infinitary's own card starts with no fields ticked.
Its 1Password CLI runs on the computer that keeps Secrets, only after the captain presses Bring into Secrets, and only for the selected fields.
The CLI needs the 1Password desktop app's CLI integration there; if it asks for native approval, only the captain gives it.
A successful import keeps sealed copies and never changes 1Password or authorizes a future use by a program.
If a value rotates, ask for a new bring with the same name and place so the captain can choose to replace it.
