# PlainCast

Share your screen with anyone — they open a link and watch. **No client app for viewers, no server to rent.**

- **Host**: runs on Windows, starts a local service with one double-click
- **Viewer**: any device with a browser, just open the URL
- **Transport**: WebRTC peer-to-peer first, automatic fallback to H.264-over-WebSocket relay

[中文说明](README.zh-CN.md) · English

![Console](docs/screenshot-console.png)

## Features

| | |
|---|---|
| Quality | 1080p60 direct, 720p60 relay (hardware H.264 via WebCodecs) |
| Latency | 100–300 ms direct, 300–800 ms relay |
| Audio | System audio supported (viewer taps once to enable) |
| Zoom | Pinch 1–6×, double-tap toggle, drag to pan |
| Multi-viewer | Independent bitrate per viewer, quality auto-allocated by viewer count |
| Deployment | No third-party service required: LAN, IPv6 or tunnel |

## Quick start

```bash
npm install
node launch.js
```

The console opens at `http://127.0.0.1:8444`. Click **开始共享** (Start sharing), pick a screen, then send the QR code or link to your viewers.

Requires Node.js 18+.

## How viewers reach you

PlainCast only listens on your machine. Whether the outside world can reach it depends on your network, so the console prints three addresses:

| Path | When to use | Notes |
|---|---|---|
| LAN | Same router | Fastest, 40–80 ms |
| IPv6 | Both sides have public IPv6 | No configuration, works across cities |
| Tunnel | Neither of the above | An SSH reverse tunnel is opened automatically |
| Port forward | Router is configurable | Most stable, one-time setup |

The free tunnel changes its hostname on every reconnect and, on the free tier, expires after 10–30 minutes.

**For a permanent URL, use Tailscale Funnel** — free, no public IP, no port forwarding, no domain, no bank card. The host installs the client once; viewers just open the link:

1. Install Tailscale and log in (GitHub or Google account)
2. `tailscale funnel --bg 8445`
3. `setx SH_PUBLIC_URL "https://<machine>.<tailnet>.ts.net"`
4. Restart PlainCast — it skips the tunnel entirely

Full walkthrough: [docs/固定公网地址-Tailscale.md](docs/固定公网地址-Tailscale.md)

## Configuration

### In the console UI

- **Max viewers** (1–50): further viewers get "观众已满"
- **Your upload bandwidth**: used for quality allocation
- **Auto-allocate**: budget per viewer = upload ÷ viewers; ≥8 Mbps → 1080p, ≥5 Mbps → 720p, otherwise 480p

A viewer who picks a quality manually keeps it and is skipped by auto-allocation.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `SH_HTTP_PORT` | 8444 | Console port (loopback only) |
| `SH_HTTPS_PORT` | 8443 | Viewer HTTPS port |
| `SH_COMPAT_PORT` | 8445 | Viewer HTTP port (no certificate warning) |
| `SH_STUN_PORT` | 3478 | Built-in STUN port |
| `SH_MAX_VIEWERS` | 6 | Viewer cap |
| `SH_PUBLIC_URL` | empty | Public URL to advertise. When set, no tunnel is opened |
| `SH_TUNNEL` | empty | Set to `cf` to prefer a Cloudflare tunnel over SSH |
| `SH_NO_OPEN` | empty | Set to 1 to skip opening the browser |

## How it works

```
Host browser (localhost)                Viewer browser
   │  getDisplayMedia capture
   │  WebCodecs H.264 encode
   ├──────────── WebRTC P2P ────────────→  direct video (preferred)
   │
   └── WebSocket ──→ local server ──→ tunnel ──→ H.264 chunks → canvas playback
                       ↑
              signaling / QR / access token
```

- The server only serves pages, relays a handful of signaling messages, and forwards relay frames
- Video never touches a third party unless the tunnel fallback is used
- The access token is stored in `data/token.txt` and survives restarts

## Building the installer

Requires [NSIS](https://nsis.sourceforge.io/):

```bash
# 1. stage the payload (app files + node.exe)
# 2. compile
makensis installer/plaincast.nsi
```

## Known limitations

- **Bandwidth is the hard cap**: N viewers means N times the upload; 1080p is ~8 Mbps each
- **Free tunnels are not stable**; the URL changes after a reconnect
- **No audio in relay mode** (audio is WebRTC-only)
- Windows system-audio capture requires sharing the *entire screen* and ticking "share audio"
- Consumer GPUs usually allow 2–5 concurrent hardware encodes; beyond that it falls back to CPU
- **The UI is currently Chinese-only**; an English UI is welcome as a contribution

## Artwork

`public/character.webp` is a decorative character illustration. **Its copyright belongs to the original artist and is not covered by the MIT license** (see [NOTICE](NOTICE)).

To use your own: replace that file (720×720, transparent WebP works best). Deleting it is fine too — the page simply renders without the decoration.

## License

MIT — see [LICENSE](LICENSE).
