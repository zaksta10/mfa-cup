# MFA Cup tournament tracker (version 1)

Live app: https://zaksta10.github.io/mfa-cup/

Right now it runs in **demo mode**: data is saved only on the device you are using.

A phone-friendly website for running the MFA Cup without pen and paper.

- **Games tab**: every game by time and pitch. Refs filter to their pitch, tap their game, press Start, log goals (with scorer) and cards, then Full time.
- **Ladders tab**: points (win 3, draw 1), goal difference, top scorers. Groups with exactly 4 teams get a grand final (1st v 2nd) and 3rd place playoff (3rd v 4th), filled in automatically once ladder games are done.
- **Admin tab**: groups, teams, players (paste a list), create games, build the timetable across the pitches, and push all upcoming games back when running late.

## Files
- `index.html`, `style.css`, `app.js`: the app itself.
- `config.js`: empty = demo mode (data stays on one device). Paste Firebase settings here to make it live across phones.
- `firestore.rules`: who can see and change data (everyone sees, only signed-in staff change).

## Not in version 1 yet
Sub timers and fair play time, a separate parent view, live match clock.
