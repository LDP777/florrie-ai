# What’s new

Artists open **More → What’s new** at `/updates`. Edit `frontend/src/pages/app-updates.js` once. The build includes an offline copy and publishes the same notes at `/florrie-updates.json`. The public file contains plain text and links, without commit evidence. Never put salon data, credentials, private links or internal incidents in it.

More and What’s new check the feed when opened, when the app returns to the foreground and when connectivity returns. A dot on More and beside What’s new means the latest group has changed since that salon last opened it on this device. Each date shows a count. New labels stay visible for the visit, including when a second change arrives on the same day. The page keeps the last working copy if a check fails. Search covers all dates.

An iPhone needs the first build with this reader installed once. Earlier builds have a fixed list. Later builds can read new announcements without an installation. A note can describe a feature that still needs an app update. Older readers only offer links to exact destinations they already know.

## With each release

1. Check what an artist or client can do. Add a dated entry for each useful change, newest first. Keep the ID stable when correcting wording.
2. Write a short title and one or two sentences. Name the button or screen to use. Keep plans, unverified approvals and private details out.
3. Link directly to the right tool or tab. Include the supporting commits in `commits`. If necessary, commit the feature locally first, then the note, and push them together.
4. Run `npm run build --workspace frontend`, `node --test frontend/src/lib/update-history.test.mjs` and `node frontend/scripts/check-updates.mjs`. Check search, links and phone layout. CI flags product changes without a history edit for review. Internal fixes do not require a public note.
5. After deployment, check the live JSON and the signed-in page. A successful iPhone archive alone cannot confirm TestFlight distribution.
