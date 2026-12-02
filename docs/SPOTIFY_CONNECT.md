# Spotify Connect in Sadda

The Account screen has one **Connect Spotify** action. It starts OAuth PKCE
with a new state and code challenge each time, using Sonora's public client ID
by default, the loopback callback `http://127.0.0.1:8989/login`, and Sonora's
scope set. A custom client ID can be set in Sources; that app must register the
same callback. No client secret is needed for sign-in.

After authorization, Sadda imports saved songs, playlists, and saved albums
through the user's Spotify token. This works for free accounts when Spotify's
Web API grants access to the requested library scopes. Premium accounts also
establish a librespot session for Spotify catalog search, browse, radio, and
native audio. The session is restored from cached credentials on later launches.

With a Premium session, Home loads Spotify's personalized Home and Made For You
shelves through the same Pathfinder queries Sonora uses. The rows retain
Spotify's titles, order, playlist and album artwork, and open their tracks in
Sadda. Browse page cards open their own Spotify shelves. Sadda's existing home
feed remains available when a native Spotify session cannot load, including
for free accounts whose library was imported.

For a Spotify track with a Premium session, the player decodes the track in
Rust through librespot and sends PCM to the system output. Sadda's existing
queue sends play, pause, seek, stop, and volume commands to that player and
uses its position and end events. If the native session is unavailable, Sadda
uses the ordinary audio source ladder. Native audio bypasses Web Audio effects
and crossfade while it plays. A real account and output device are required to
verify Spotify's audio delivery end to end.
