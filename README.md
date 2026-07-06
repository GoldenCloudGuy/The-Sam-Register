# The Sam Register

Firebase-based registry for uploading containerized application artifacts (ZIPs), indexing them in Firestore, and serving public, stable download URLs consumable by curl/wget/PowerShell/gsutil.

## Features

- Email/password login for the web UI (uploads require login; downloads are public in open mode)
- Upload a ZIP or a folder (folder zipped client-side) with resumable progress
- Automatic manifest.json generation via Cloud Functions with SHA-256 and metadata
- Firestore indexing of apps and releases; stable `latest` pointer in Storage and Firestore
- Deterministic public URLs and CLI copy buttons
- Optional signed-URL endpoint for future lockdown

## Architecture

- Hosting: static assets under `public/`
- Auth: email/password
- Storage layout:
  - `apps/<slug>/<version>/artifact.zip`
  - `apps/<slug>/<version>/manifest.json`
  - `apps/<slug>/latest/artifact.zip` and `apps/<slug>/latest/manifest.json`
- Firestore:
  - `apps/{slug}`: `{ name, slug, created_at, updated_at, latest: { version, storage_path, manifest_url } }`
  - `apps/{slug}/releases/{version}`: manifest fields plus `uploader_uid`
- Functions: onFinalize processor, signed URL endpoint

## Setup

1) Prereqs: Node 20, Firebase CLI, a Firebase project

2) Configure

```bash
firebase use <YOUR_PROJECT_ID>
```

3) Install functions deps

```bash
cd functions && npm i && cd ..
```

4) Rules (open mode for dev/demo)

```bash
firebase deploy --only firestore:rules,storage:rules
```

5) Deploy Hosting + Functions

```bash
firebase deploy
```

Open `https://<YOUR_PROJECT_ID>.web.app` and sign up on `/login.html`.

## Uploading

On `/` (Dashboard): fill Name, Slug (auto), Description, Version (defaults to UTC timestamp), pick a `.zip` or choose a folder (zipped client-side), then Upload. Upload is resumable with pause/resume. On completion, the page waits for `manifest.json` to appear.

## Downloading from CLI

Replace `MY_PROJECT_ID`, `SLUG`, `VERSION` as needed.

1) curl

```bash
curl -L -o SLUG.zip \
  https://firebasestorage.googleapis.com/v0/b/MY_PROJECT_ID.appspot.com/o/apps%2FSLUG%2FVERSION%2Fartifact.zip?alt=media
```

2) wget

```bash
wget -O SLUG.zip \
  "https://firebasestorage.googleapis.com/v0/b/MY_PROJECT_ID.appspot.com/o/apps%2FSLUG%2FVERSION%2Fartifact.zip?alt=media"
```

3) PowerShell (Windows)

```powershell
Invoke-WebRequest `
  -Uri "https://firebasestorage.googleapis.com/v0/b/MY_PROJECT_ID.appspot.com/o/apps%2FSLUG%2FVERSION%2Fartifact.zip?alt=media" `
  -OutFile "SLUG.zip"
```

4) Latest

```bash
curl -L -o SLUG-latest.zip \
  https://firebasestorage.googleapis.com/v0/b/MY_PROJECT_ID.appspot.com/o/apps%2FSLUG%2Flatest%2Fartifact.zip?alt=media
```

5) Checksum verify

```bash
shasum -a 256 SLUG.zip
# Compare with sha256 in manifest.json
```

6) gsutil

```bash
gsutil cp gs://MY_PROJECT_ID.appspot.com/apps/SLUG/VERSION/artifact.zip ./SLUG.zip
```

## Secure mode (optional)

- Switch Firestore/Storage rules from open to auth-required (see commented examples in `firestore.rules` and `storage.rules`).
- Use the signed URL endpoint: `https://us-central1-MY_PROJECT_ID.cloudfunctions.net/signedUrl?slug=SLUG&version=VERSION&minutes=15`.

## Troubleshooting

- If `manifest.json` does not appear after upload, check Functions logs.
- Large folders: zipping happens client-side; ensure browser has enough memory and leave the tab open during zipping.
- Resumable uploads: pause/resume supported; progress is displayed.


