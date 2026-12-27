# PopcornSync

![Two people in two homes, watching the same film](app/public/preview.png)

**Movie night from two homes.** Two people open a website, one of them picks a movie file from their own laptop, and both watch it together: in sync, in its original quality, with voice and chat.

**[Open PopcornSync](https://popcorn-sync.vercel.app)**

There is no account, no upload and nothing to install. The movie goes straight from one browser to the other, also a 4K HDR film of tens of gigabytes. No server ever holds it.

## What it does

- **Plays the file as it is.** MKV, MP4, MOV and WebM keep their picture bit for bit, HDR included. Sound that Chrome can't play (Dolby Digital, DTS, TrueHD) is converted on the way. Old films such as AVI, WMV and MPEG are converted whole, while they play.
- **Keeps both in step.** Play, pause and jump from either side. If one laptop has to wait, the other waits with it.
- **Voice and chat beside the movie**, with subtitles from a file or from inside the movie.
- **Shares a screen** when the film isn't a file.
- **Asks who is at the door.** Having a room's link isn't enough: a new laptop has to be let in, and both sides see the same number to check who it is.

![Someone knocks at the room](docs/pictures/door.png)

## How it works

![The movie goes straight from the laptop that has it to the other one, over 16 connections. Voice, chat and who pressed what go both ways. Public servers only help the two find each other.](docs/pictures/how-it-works.png)

Everything runs in the two browsers; the website itself is a handful of static files. Some of the more interesting parts:

- **A 4K film over an ordinary line.** Chrome's data channels slow down after every lost packet. On a line that loses 0.03 to 0.3% of its packets, one connection carried 3 to 17 Mbps in our measurements, however fast the line was, and a 4K film needs about 20. So the film's data goes over 16 connections at once, with flow control of its own.
- **No server to meet at.** The two laptops find each other through public Nostr relays, which see only encrypted messages. Eight are used at once, so that some may fail.
- **Two clocks as one.** The laptops measure the difference between their clocks, agree on who pressed what first, and close small gaps by playing 1 to 5% faster or slower for a moment.
- **FFmpeg in the page.** Two [builds of our own](app/converter), one small enough for everybody and one for old films, run as WebAssembly in the background.
- **A door instead of a password.** Every browser has a key that can't be copied out of it. It signs the connection it is used on, so nobody in the middle can pass it on.

The details, the reasons and the measurements are in the [developer notes](app/README.md), the design in [docs/design](docs/design/README.md), and what others can see in the [privacy page](https://popcorn-sync.vercel.app/privacy.html).

## What it needs, and what it can't do

- A laptop or desktop with a current Chrome or Edge, on both sides. On a phone you can only look around and send yourself the link.
- For a film in its original quality, the upload speed of whoever has it must be above the film's bitrate. The lobby measures it and says so.
- Some home and office networks don't allow a direct connection. PopcornSync has no server to go around that yet, so there the two can't connect.
- Streaming services protect their films, and those stay black when a screen is shared.
- Two people to a room.

## Run it yourself

Node 22.18 or later.

```sh
cd app
npm ci
npm run dev       # http://localhost:5173
npm test          # needs no movie
npm run build     # static files in app/dist
```

`app/scripts` has the checks that play whole movie nights in a real Chrome; the [developer notes](app/README.md) say how to run them.

| Folder | What is in it |
| --- | --- |
| [app](app) | The website |
| [app/converter](app/converter) | The two FFmpeg builds, and the recipe for them |
| [docs/design](docs/design) | The design: screens, words, components, mockups |
| [spikes](spikes) | Two early experiments, from before there was an app |

Found a problem? [Report it](https://github.com/Shreyansh303/PopcornSync/issues/new?template=problem.yml), but leave out your room's link: reports are public.

## Licence

© 2026 Shreyansh Jain. The code is under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only). You may use, change and share it. If you give a changed version to others, or let them use it over a network, as a website for example, you have to offer them its complete source code under the same licence.

The name PopcornSync, its logo and its mascot are not part of that licence: a version of your own needs its own name and logo. For other terms, [open an issue](https://github.com/Shreyansh303/PopcornSync/issues).

Versions up to 25 December 2026 (commit `1ba6c40`) were published under the MIT licence.

The two FFmpeg builds in `app/converter` have licences of their own: LGPL 2.1 or later for `sound`, GPL 2 or later for `film`, which contains x264. Their [complete source](https://github.com/Shreyansh303/PopcornSync/releases/tag/converter-1) is in a release of this repository. The player experiment in `spikes` still uses [`@ffmpeg/core`](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15) 0.12.10, which is under the GPL. Everything else the site is built with is on the [credits page](https://popcorn-sync.vercel.app/credits.html).
