# Connect your WhatsApp (session guide)

This guide is for anyone deploying their own copy of the Alphabolt
WhatsApp bot. It covers how to link your WhatsApp number, where the
session lives, and what to do when the link breaks.

Note: the live pairing flow has not been retested end to end yet. The
steps below describe how the code and the pair page are built to work.
If a step behaves differently, that is a bug, not a step you did wrong.

## Link your number with the pair page

Use the pair page. It gives you a pairing code or a QR code, and then a
session ID you paste into your bot deployment.

Live pair pages:

- Live now: https://lyric-video-generator-frontend.vercel.app/pair.html
- Live only after 6 January 2027: https://alphabolt-whatsapp-bot.vercel.app/pair.html
  (the bot site cannot redeploy until the Vercel pause on that account
  lifts, so use the lyric site page until then)

### With a pairing code

1. Open the pair page and enter your WhatsApp number with the country
   code, digits only, no plus sign and no spaces. Example: 15559003377.
2. Tap Get pairing code. An 8 character code appears, and a 10 minute
   countdown starts.
3. On your phone, open WhatsApp, go to Settings, then Linked Devices.
4. Tap Link a Device, then Link with phone number instead.
5. Type in the code. Keep the pair page open until it says connected.
6. Your session ID appears. It is shown once only. Copy it now, or tap
   Download session.txt. After this the server deletes it and cannot
   show it again. If you close the page without saving it, pair again
   for a fresh one.

### With a QR code

1. Open the pair page and enter your number the same way as above.
2. Tap the QR code tab.
3. On your phone, open WhatsApp, go to Settings, then Linked Devices,
   then tap Link a Device.
4. Scan the QR code on the page. Keep the page open until it says
   connected.
5. Copy or download your session ID the same way as above. It is shown
   once only. If the QR code does not load, use the pairing code tab.

### Put the session ID into your bot

1. In your bot deployment, add this environment variable, pasting the
   full value from the pair page:

   SESSION_ID=ALPHABOLT~...

2. Start the bot. On its first start it reads SESSION_ID, checks that
   it is a valid registered session, and saves it into its own
   database (MongoDB). After that the bot no longer needs the variable.
3. Remove SESSION_ID from your deployment settings after that first
   successful start. Anyone holding that value can act as your
   WhatsApp number, so do not leave it lying around, and never share
   it with anyone. Alphabolt will never ask you for it.

The bot refuses a bad SESSION_ID instead of crashing. If the value is
not an ALPHABOLT~ string, is malformed, is for the wrong version, or is
not a registered session, the bot logs a clear line, leaves whatever
session it already has untouched, and carries on so you can pair
normally. A SESSION_ID is also ignored when the bot already has a
session saved, so it can never overwrite a working login.

## Link your number from the bot dashboard

If you are running the bot yourself and can open its dashboard, you do
not need the pair page or a SESSION_ID.

1. Open your deployed app URL and log in to the dashboard with your
   ADMIN_PASSWORD.
2. Pair your number, either way:
   - QR code: your QR code appears on the QR page of the dashboard.
     Scan it with WhatsApp (Settings, then Linked Devices, then Link
     a Device).
   - Number code: in the pairing section of that same dashboard, enter
     your WhatsApp number (country code plus digits). A code appears
     on screen. On your phone, go to WhatsApp, Settings, Linked
     Devices, Link a Device, Link with phone number instead, then
     enter the code.
3. Done. The session is stored in MongoDB, so you pair once. Send
   -help to the bot to test.

The dashboard can also export your live session as a SESSION_ID value
(Health page, session export). That is how you move a working login to
another deployment: export it, paste it as SESSION_ID on the new
deployment, start it once, then remove the variable. Exporting never
changes or clears the session on the bot it came from.

## When the session expires or is revoked

You will know the link is gone when the bot stops answering, the
dashboard Health page shows the bot as unregistered or needing pairing,
or the owner gets a "Bot Logged Out" notice. This happens when you log
the number out from your phone (WhatsApp, Settings, Linked Devices),
when WhatsApp drops the device, or when the saved session is cleared.

To recover:

1. Clear the dead session. Any one of these does it, and each one only
   wipes the saved login (the AuthState records). Groups, settings,
   scores, logs and everything else are untouched.
   - Dashboard: Health page, Connection Management, Logout Bot. This
     logs the bot out of WhatsApp and clears the saved session.
   - Dashboard: Health page, Clear Auth. This clears the saved
     session without a WhatsApp logout call, for when the session is
     already dead on WhatsApp's side.
   - WhatsApp: send -logout from the owner number, then reply yes
     within 60 seconds. Reply no, or send -logout cancel, to stop.
     Only the owner can do this.
2. Pair again from scratch. Use the dashboard QR code or pairing code,
   or get a fresh session ID from the pair page and set it as
   SESSION_ID before the next start.
3. If you reuse SESSION_ID, use a fresh one from a new pairing. An old
   session ID from a revoked login will be refused on startup, and the
   bot will wait for a normal pairing instead.

## What the error messages mean

When a pairing attempt fails, the pair page shows a plain message, not
just a code. Each one says what happened and what to do next.

- 401, WhatsApp refused this pairing. Request a fresh code and try
  again.
- 403, WhatsApp blocked this pairing attempt. Wait a few minutes, then
  request a fresh code.
- 405, WhatsApp rejected this connection because the app version is out
  of date. Try again, the server fetches the current version each time.
- 408, WhatsApp took too long to respond. Check your connection, then
  request a fresh code.
- 411, WhatsApp closed the connection because the request was
  incomplete. Request a fresh code and try again.
- 428, The connection to WhatsApp dropped before linking. Try again,
  the server fetches the current version each time.
- 440, Your WhatsApp session expired before linking. Request a fresh
  code and try again.
- 500, WhatsApp had a server error. Wait a moment, then request a fresh
  code.
- 503, WhatsApp is temporarily unavailable. Wait a few minutes, then
  request a fresh code.
- 515, WhatsApp needs a moment to restart the connection. Wait a few
  seconds, then request a fresh code.
- Any other code, the connection to WhatsApp dropped. Request a fresh
  code.

Codes expire in 10 minutes. If a code runs out, or an error above tells
you to try again, request a fresh code from the pair page and start
from step 1. Repeated failures with the same number can mean WhatsApp
is rate limiting that number, so wait a while before trying again.

## Safety notes

- Never share your pairing code or your session ID with anyone. Anyone
  holding the session ID can act as your WhatsApp number.
- The pair page never saves anything in your browser storage, and it
  never puts session material in the page URL.
- The pairing server deletes your session the moment you download it
  once, or after 10 minutes, whichever comes first. It never keeps a
  copy.
