# SpiffoLab Mod Index

Public, append-only Steam Workshop manifest metadata index for **Project Zomboid** (AppID `108600`), consumed on demand by [SpiffoLab](https://github.com/haf-hunter/SpiffoLab).

## What Is Stored Here (and What Is Not)

- Stored: public `publishedfileid` -> list of `{ id (manifestId), t (time_updated), s (file_size), b (build tags) }`
- Zero mod files, zero copyrighted assets, zero personal user data.
- Sharded into `256` deterministic JSON buckets under `buckets/<00..ff>.json` where `bucket = BigInt(workshopId) % 256n` formatted as lowercase 2-digit hex.

## Bucket Schema v1

```json
{
  "v": 1,
  "b": "3a",
  "u": 1797350000,
  "m": {
    "2392709985": [
      { "id": "8234567890123456789", "t": 1796000000, "s": 1048576, "b": ["42", "42.23"] }
    ]
  }
}
```

## Setup & Automation

1. Create public GitHub repository `haf-hunter/SpiffoLab-ModIndex` and push this folder.
2. (Optional, recommended for deep `bootstrap` crawls) Add `STEAM_API_KEY` as a repository secret so `IPublishedFileService/QueryFiles/v1` can paginate through 100 items per request. Without the secret, the crawler falls back to public Workshop browsing + `ISteamRemoteStorage/GetPublishedFileDetails/v1`.
3. Trigger `Crawl PZ Workshop Manifests` manually once with `mode = bootstrap` (`max_pages = 150`), then let the daily `incremental` cron keep every manifest change archived.
