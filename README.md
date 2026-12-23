# PopcornSync

A private website for two people to watch a movie together from different homes: the movie streams directly from one browser to the other in its original video quality, in sync, with voice and text chat.

## Status

Early testing. The `spikes/` folder holds two throwaway tests that check the riskiest parts before the real app is built:

- `spikes/player`: plays a local 4K HDR MKV in the browser, repackaged on the fly with the video untouched.
- `spikes/connection`: links two browsers directly and checks that the link holds a movie's bitrate for 30 minutes.

Each spike is a standalone Vite project with its own README.

## Requirements

- Chrome or Edge, current version, on Windows or macOS.
- Node.js 20 or later to build locally.

## Copyright

© 2026 Shreyansh Jain
