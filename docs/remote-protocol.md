# Remote (HeyKasa Connect): how a device joins

One device plays the sound. Every other device signed in to the same account sees it and can steer it: play, pause, next, previous, seek, volume, add songs, start a new list there, or move the music to itself. This is what the website and the Windows app do. A phone app that speaks the protocol below shows up next to them.

All messages travel on one private realtime channel per account. The server checks each message and signs it, and every device checks the signature before acting. A device never trusts an unsigned broadcast.

## 1. Get the grant

`GET https://heykasa.vercel.app/api/remote` with the account's session cookie (the same one the app already uses for `/api/history`).

```json
{
  "success": true,
  "channel": "remote-3f…",
  "publicKey": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" },
  "realtime": { "url": "https://<project>.supabase.co", "key": "<anon key>" }
}
```

- `401`: not signed in. Remote is only for signed-in accounts.
- No `realtime` field: Remote is switched off on this deployment. Hide the feature.

## 2. Join the channel

Use Supabase Realtime **broadcast** on `channel`, with `config.broadcast.self = false`. On Android use `supabase-kt` (`realtime-kt`); on iOS use `supabase-swift` (`Realtime`). Connect with `realtime.url` and `realtime.key`. No Supabase sign-in is needed: the anon key only opens the socket, and the signatures do the trust.

Listen to two broadcast events: `presence` and `command`.

## 3. Check every message

Each broadcast payload is an envelope `{ "message": "<JSON string>", "signature": "<base64url>" }`.

1. `signature` is ECDSA P-256 over SHA-256 of the UTF-8 bytes of `message`, in raw `r‖s` form (64 bytes, IEEE P1363), base64url without padding. Verify it with `publicKey` (JWK). Android: `Signature.getInstance("SHA256withECDSA")` needs DER, so convert `r‖s` to DER first. iOS: `P256.Signing.ECDSASignature(rawRepresentation:)`.
2. Parse `message`: `{ roomId, event, senderId, role, payload, at, id }`. `senderId` is `<accountId>:<deviceId>`.
3. Drop it unless `roomId == channel`, `event` matches the broadcast event, `|now − at| ≤ 30 s`, and `id` was not seen in the last 30 s. Also drop it if it is older than the newest message you already accepted from the same `senderId` and event, so late messages can't undo newer ones.
4. Act on `payload`.

## 4. Say what you play (presence)

Every 25 s, at once when the song, play state, volume or upcoming songs change, and when the app comes to the foreground, send:

`POST https://heykasa.vercel.app/api/remote` with the session cookie and the header `Origin: https://heykasa.vercel.app` (the server refuses writes without a trusted origin):

```json
{ "event": "presence", "payload": {
  "deviceId": "8–40 chars A-Z a-z 0-9 -, random per install",
  "name": "Android phone",
  "playing": true,
  "track": { "id": "<11-char YouTube video ID>", "title": "…", "channel": "artist", "thumbnail": "https://i.ytimg.com/vi/<id>/hqdefault.jpg" },
  "position": 61, "duration": 214,
  "volume": 80,
  "upcoming": ["<video ID>", "…"]
} }
```

The answer is `{ "success": true, "data": { "message", "signature" } }`. Broadcast `data` as the payload of a `presence` event on the channel.

- `track` is `null` when nothing is loaded. Local files have no video ID: send `track: null` while one plays.
- `volume` is 0–100 and optional. `upcoming` holds at most 20 IDs of the songs after the current one, and is optional.
- Devices not heard from for 70 s drop off the other devices' lists.

## 5. Obey commands

A `command` payload is for you only when `payload.target == your deviceId`. Ignore the rest.

| `action` | Extra fields | Do |
|---|---|---|
| `play` / `pause` | – | Resume or pause. |
| `next` / `previous` | – | Skip. |
| `seek` | `position` (seconds) | Seek the current song, then send presence. |
| `volume` | `volume` 0–100 | Set the app's volume, then send presence. |
| `queue` | `ids` (1–50 video IDs), `mode` | Load the songs (catalog or `/api/youtube-videos?id=…`). `"next"`: play them right after the current song, in order. `"queue"`: add them after the songs already added by hand ("Add to queue"), in order. `"end"`: add them at the end of the queue. Then send presence. Ignore it while in a Jam. |
| `transfer` | `state`: `{ queue: [video IDs, ≤100], index, position, playing, radio? }` | Replace your queue with these songs and start `queue[index]` at `position`, playing if `playing`. With `radio: true`, keep adding similar songs when the list runs out (it was started from a single search or home song). This is both "move the music here" and "a controller started a new list on this device". |
| `pull` | – | Another device wants your music: send it a `transfer` with your queue, current index, position and play state. Keep playing until its presence shows it plays that song, then pause. |

To send a command yourself (to steer another device), POST `{ "event": "command", "payload": { "deviceId": <you>, "target": <them>, "action": …, …extra } }` the same way and broadcast the signed `data` as a `command` event.

## 6. Controller mode (what the website does)

When the person picks another device in the device list, that device keeps the sound and this one becomes its remote:

- Show a green **Playing on {name}** bar with **Play here** (send `pull`) and a close button.
- Show that device's song, a clock (`position` + time since its last presence while `playing`), play/pause, previous/next, seek and volume. All of them send commands.
- A song the person starts here goes out as `transfer` with that list. Songs they queue go out as `queue`. Nothing plays locally.
- If the device hasn't sent presence for 35 s, or drops off the list, stop controlling it and say so.
- Don't offer control of a device that is in a Jam.
- Actions a device does because another device told it to are never sent back out as commands.

## Limits

- Each account may send 120 Remote messages a minute. Keep presence to the moments listed above.
- A message body is at most 8 KB.
- A device in a Jam sends `"jam": true` in presence and ignores `transfer`, `pull` and `queue`.
- Send presence for volume and queue changes at most once they settle (about 600 ms after the last change), not on every step of a slider.
