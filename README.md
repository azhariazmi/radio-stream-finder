# Radio Stream Finder

**The user gives us a station name or a URL; our job is to find its actual playable audio URL.**

Radio Stream Finder is an audio URL discovery tool. It is not intended to become a radio directory or media portal.

## Current milestone

### Stage 1 — Station name search
- Search radio stations by name through the public Radio Browser API.
- Return the directory's resolved stream URL when available, falling back to the original URL.
- Show station name, format, bitrate, country, language, source and directory-reported status.
- Deduplicate results by stream URL.
- Copy a stream URL or attempt playback in the browser.
- Clearly label candidates as **unverified** until our own playback/endpoint verification is implemented.

Radio Browser API documentation: https://docs.radio-browser.info/

## Architecture

- **Frontend:** static HTML, CSS and JavaScript hosted on Vercel.
- **Backend:** Cloudflare Worker.
- **Database:** Cloudflare D1, retained for saved discoveries and existing records.
- **Source control:** GitHub.

## API

### Health
`GET /api/health`

### Search stations
`GET /api/search?name=Suria%20FM`

The search endpoint returns candidate stream URLs and directory metadata. A Radio Browser status is third-party directory information; it is not a guarantee that a stream will play in a browser or player.

### Existing endpoints
- `POST /api/scan`
- `GET /api/sources`
- `GET /api/stations`
- `GET /api/streams`
- `GET /api/podcasts`
- `GET /api/widgets`
- `GET /api/scans`
- `GET /api/export`

## Planned discovery stages

1. Station name search across multiple radio sources.
2. Inspect a radio website URL, including audio tags, metadata and embedded players.
3. Parse M3U, M3U8, PLS and other supported playlists.
4. Verify endpoint reachability and, where possible, actual audio playback.
5. Add provider adapters and export options.

## Verification terminology

- **Discovered:** a source provided a candidate URL.
- **Reachable:** an endpoint responded to an HTTP check.
- **Playable:** an actual audio response was confirmed using a compatible playback test.

These states must not be treated as interchangeable.
