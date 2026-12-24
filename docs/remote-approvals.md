# Remote approvals

Agent Locker can message you when an agent needs approval. The message has a link
to one request. You can approve or deny it from your phone without signing in.

This is optional. Requests always appear in the web app too.

## Set up a channel

Open **Settings → Remote notifications**. Set up one or more:

| Channel | What you enter | Notes |
| --- | --- | --- |
| Telegram | Bot token and numeric chat ID | Create a bot with @BotFather and send it a message first. |
| ntfy | Topic on ntfy.sh, 16–64 characters | Anyone who knows the topic can read it. Use **Generate**. |
| Webhook | A public `https://` URL | Sent as a JSON POST. Redirects are not followed. |

**Send test** checks the channel. A test never contains an approval link.

Details are encrypted with `LOCKER_ENCRYPTION_KEY` before they reach D1. The app
and API never show them again. Enter them again to change them.

**Anyone who can read the channel can approve requests.** Use a private chat, a
random topic or an endpoint you control. The message includes the agent name, the
operation and its target, such as a file path or host. The service you choose sees
this and the link. It does not see file contents or request bodies.

## Decide from a phone

1. Open the link. You see the agent's pass, the exact request, its content and
   the time left.
2. Tap **Approve** or **Deny**. The next page confirms which one was recorded.

The page has no script and loads nothing else. The countdown and the animations are
CSS. They are off when the phone asks for reduced motion. A used, expired or wrong
link shows no agent name and no request details.

Opening the link decides nothing and runs nothing. Link previews and scanners are
safe. Each view adds one audit entry and counts toward a rate limit.

The page shows the first 4,000 characters of a body or new file. Files over
256 KiB and binary files are described, not shown. It says when something is left out.
Invisible characters appear as codes such as `\u{e0041}`. Use **Open the full review** to see everything in the app.

## What a link can do

- It works for one request, until that request expires.
- One decision uses it up. A second tap changes nothing.
- The Approve and Deny buttons carry separate signed tokens. Neither works as the other.
- A changed link fails before the database is used. It leaves no audit entry.
- D1 stores only a hash of the link's random value. A database copy cannot rebuild a link.
- The server repeats every normal check: credential, grants, file version, policy and expiry.
- Replacing, turning off or removing a channel stops the links it sent. A message
  still being prepared for the old channel gets no link and is not sent, even if
  you add the channel again at once.
- Changing `LOCKER_ENCRYPTION_KEY` or `DEPLOYMENT_ID` stops all links. Use the web app.

Limits are 60 views and 10 decision attempts per link each minute. Decisions from
a link appear in the audit log as `Owner (Telegram link)`, with the channel name.

## Webhook format

```json
{
  "type": "approval.requested",
  "approval_id": "<approval-id>",
  "agent": "Release assistant",
  "operation": "file.write",
  "target": "/projects/notes.md",
  "expires_at": 1798070400000,
  "text": "Release assistant asks to replace a file. Review: https://…/review/…",
  "url": "https://<your-worker>/review/<token>"
}
```

A test has `"type": "test"`. Treat `url` as a password. Do not log it. `agent`
and `target` are exact values and can contain invisible characters. Treat them as
untrusted text.

## When a message does not arrive

Each channel gets one attempt per request, with an eight-second limit. A failure
never blocks or changes the request. Settings shows the last result. Activity
lists failed sends. The provider's reply text is not stored.

## Not included

There is no reminder, no retry and no choice of ntfy server. There is no signature
header on webhooks. A native iOS app with push is future work.
