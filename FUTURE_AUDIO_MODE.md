# Earmarked: "Real Recording" mode (post-launch, no date)

Idea from Jason (2026-11-05): add a toggle so students can switch from the synth player to the
existing human play-along track for the same tune. Some students love the real fiddle and the
better guitar. Learn the tune in synth mode (loop, slow down, highlight), then flip to the real
track to practice with it, without leaving the Practice Engine for the lesson page.

Why this is hard to sync: the full tracks have a gradual, incremental speed-up, were not recorded
at uniform tempos, and often play the tune more times than the XML's form.

## The ladder (each step shippable on its own)

**1. TOGGLE — plain audio, no sync.** Small. ~1-2 days of engine/UI work.
- `audioTrack` URL per slug in music/index.json; toggle "Synth / Real recording".
- Audio mode = HTML5 <audio>: play/pause/scrub. Synth layers, count-in, highlight switched off.
  Sheet music stays on screen (static) — or hidden, for memorizing.
- Bonus, nearly free: `playbackRate` with `preservesPitch` gives a "slower" button
  (e.g. 75 / 90 / 100%) with OK quality down to ~75%. A-B loop by TIME (drag two points on
  the scrub bar) is also cheap. So mode 1 loses BAR-aware looping, not looping entirely.
- The real work is content, not code: match each tune slug to the right track
  (same key? same arrangement? which version?), and host the MP3s somewhere.
- BLOCKER to check first: the app is publicly reachable (GitHub Pages). Paid play-along
  track URLs in a public JSON = paid tracks leak. Ship after the December library lock,
  or serve audio from a gated location.

**2. SYNC — a beat map per track.** Medium. ~1 week engine + ~15-30 min per tune.
- Store the timestamp of every bar's downbeat for each recording. The highlight follows the
  map, so the gradual speed-up stops mattering — the map absorbs it.
- Build the map by tapping along once ("tap tool" in the app, dev-only), or auto beat
  tracking (librosa) + a quick human check. Tapping is more reliable for fiddle tracks.
- Also map the recording's form (e.g. intro + AABB x3) onto the XML's measures.
- Payoff: bar-aware looping and the sheet-music highlight both come back in audio mode.

**3. STRETCH — tempo control on real audio.** Hard-ish, quality-capped.
- Scale the beat map + playbackRate. Sounds fine within ~±15-20%; mushy beyond.
- Pairs with the hybrid idea: real audio near the recorded tempo, synth when far from it.

Mnemonic: **Toggle → Tap → Tempo.** Ship the toggle, tap the beats, then (maybe) touch tempo.

See also FUTURE_VIOLIN_SOUND.md (step 4 STUDIO is the pre-rendered-audio cousin of this idea).
