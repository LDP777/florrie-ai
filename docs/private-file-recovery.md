# Recovering private uploads

[Supabase database backups](https://supabase.com/docs/guides/platform/backups) contain storage metadata. Restoring the database alone leaves the files missing. This tool backs up the contents of the private `florrie-private` bucket. Public posts, logos and the database have separate recovery needs.

The tool has no schedule and never uploads or deletes a live object. A passing local rehearsal tells us the code works. Mark recovery ready only after a scheduled copy, a missed-run alert and an isolated restore from the independent copy have all been checked.

## Set up the backup host

Use a trusted Node 22 host and an encrypted filesystem. Mount storage outside the production account. Limit writes and protect previous snapshots from changes. Use a separate recovery location. Keep both roots private to the operator (0700). Keep credentials out of arguments, source control, logs and the backup destination.

* Set `FLORRIE_BACKUP_PROJECT` to the expected Supabase project reference. For inventory and backup only, inject `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` from the secret store. Use the project's standard HTTPS URL.
* Point `FLORRIE_BACKUP_KEY_FILE` at a protected regular file (0600) containing exactly 32 random binary bytes. Keep an independent recovery copy in a vault with a named second custodian. Record the key version alongside the snapshot ID without recording the key. Test access before relying on it. Rotate for new copies and retain the earlier keys until their copies expire.
* Agree the recovery window and retention period. Supply the actual UTC expiry for each copy. Enforce deletion at the destination, including old versions. Expiry blocks this tool from reading an old archive. It cannot erase a remote copy.

Run from the repository root. Inventory only reads metadata. Compare the count and byte total with a separate privileged database query.

```sh
node backend/scripts/private-files.mjs inventory
node backend/scripts/private-files.mjs backup "$BACKUP_ROOT" "$EXPIRY_UTC"
node backend/scripts/private-files.mjs verify "$BACKUP_ROOT/$SNAPSHOT"
```

```sql
select count(*) as files, coalesce(sum((metadata->>'size')::bigint), 0) as bytes
from storage.objects where bucket_id = 'florrie-private';
```

Use the returned directory name for `SNAPSHOT`. Only accept a successful exit. Alert on errors, missing runs and unexpected changes in counts or bytes. Repeat verification from the independent destination without live credentials. Preserve the last known good copy within retention. Investigate any empty inventory or count mismatch. A busy bucket can change during a copy, so retry after checking the listing. A second inventory check catches changes visible at the end of the run. It cannot give a transactional snapshot across the database and file store.

The tool checks ownership folders, paginates to the end and processes one file at a time. It encrypts the manifest and each object with AES-256-GCM, a fresh random nonce and context tied to the project and bucket. The encrypted manifest records object versions and SHA-256 hashes. Snapshot size and object count remain visible. A file above 128 MiB or a manifest above 16 MiB stops the run. Monitor these limits as usage grows.

## Detect a missed or damaged copy

On the independent recovery host, run `node backend/scripts/private-files.mjs check-latest "$BACKUP_ROOT" 26` from a separate monitor. The last argument sets the maximum age in hours. Choose a limit that fits your schedule. Point the command at one project and key per directory. It only needs the project reference, local key and read access to the copies.

The check reads the encrypted creation dates, verifies the newest complete snapshot and reports counts and age. It exits unsuccessfully for a missing, stale, expired or damaged latest copy. Alert on a failed check or a missing heartbeat and test both alerts. Running this command locally does not schedule copies or deliver alerts.

## Rehearse recovery without contacting clients

1. Restore the database into an isolated environment. Disable mail, messaging, push, payments, scheduled jobs and external callbacks there. Restrict operator access. Match the database recovery point to the snapshot.
2. Replay all erasures and withdrawals through the present from an independent record. Check active ownership, references and permissions for each file. Exclude deleted salons, removed clients, withdrawn images and anything uncertain. Pause if the deletion record is unavailable. The tool cannot decide consent. Never generate an approval list from a backup alone.
3. Build a fresh 0600 JSON file from the reviewed records. Use the exact storage object name, ID and `updated_at` string in the same format returned by Storage. The example below uses fictional values. Replace every value. Approval expires after 24 hours. Recheck for new deletions before putting anything back into service.

```json
{
  "project": "abcdefghijklmnopqrst",
  "erasureChecked": true,
  "checkedAt": "2026-05-10T12:00:00Z",
  "files": [{
    "path": "11111111-1111-4111-8111-111111111111/gallery/example.png",
    "id": "22222222-2222-4222-8222-222222222222",
    "updated_at": "2026-05-01T00:00:00.000Z"
  }]
}
```

```sh
node backend/scripts/private-files.mjs extract "$BACKUP_ROOT/$SNAPSHOT" "$APPROVAL_FILE" "$ISOLATED_ROOT"
```

Extraction authenticates the whole snapshot and checks every requested version before writing any plaintext. Only approved files appear in a new private directory. Test authorised preview, cross-salon denial, signed link expiry and the absence of erased files in isolation. Record elapsed time, counts, the recovery point and any gaps. Never put personal details or credentials in the incident log. Remove the isolated copies and approval file after the exercise. Check for private `.incomplete-*` directories after a host crash. Treat an interrupted extraction as sensitive plaintext.

For a real incident, have the incident owner reconcile changes since the snapshot, repeat the deletion checks and approve any separate production recovery. Keep messaging disabled in the restored environment throughout the rehearsal.

Run the fictional two-salon tests with `npm test --workspace backend -- tests/unit/private-files.test.js`.
