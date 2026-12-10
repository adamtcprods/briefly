# Briefly

Briefly is a source-grounded research workspace. It stores sources in private Supabase Storage, extracts PDF text (with local OCR for scanned pages), and answers questions with page citations via Gemini's Interactions API. Optional local semantic search indexes PDFs, images, audio, and video.

## Architecture

- **Web app (`src/`):** Next.js + Bun frontend and API routes for notebooks, uploads, search, and grounded Q&A.
- **Processor worker (`processor/worker.py`):** Python background worker that extracts PDF text, runs local OCR on scanned pages, and indexes media/text embeddings.
- **Supabase:** Auth, Postgres (with keyword and vector search), and a private `documents` Storage bucket.
- **Local `llama.cpp` servers:** OCR server (port `8081`) and optional multimodal embedding server (port `8082`).

## Prerequisites

- [Bun](https://bun.com/docs/installation) >= 1.4.5 and Python 3.10+ (`venv`)
- Linux CPU with >= 16 GB RAM (no GPU required)
- Supabase project (or Docker + [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) for local development)
- Gemini API key (`GEMINI_API_KEY`)
- `llama.cpp` ([official installer](https://llama.app))
- `ffmpeg` and `ffprobe` (optional; required for native worker audio/video semantic search)

## Setup

### 1. Environment and Supabase

Copy `.env.example` to `.env.local` and set:

- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (server-only)
- `GEMINI_API_KEY`
- `PROCESSOR_SHARED_SECRET` (e.g. `openssl rand -hex 32`)

**Local Supabase (fresh database only — `db reset` deletes local data):**

```sh
supabase start
# Copy the printed URL, publishable key, and secret key into .env.local
supabase db reset
```

On an existing local database, run `supabase migration up` instead of `db reset`. Apply pending migrations even if embeddings are disabled; keyword search relies on the database search function.

**Hosted Supabase:**

```sh
supabase link --project-ref <project-ref>
supabase db push
```

Configure the Auth site URL and email confirmation settings in Supabase.

> [!NOTE]
> The migration creates a private `documents` bucket with a 25 MiB limit. If you change `MAX_PDF_BYTES` or `MAX_MEDIA_BYTES`, update the Supabase Storage limits to match.

### 2. OCR server

Install `llama.cpp` if needed:

```sh
curl -LsSf https://llama.app/install.sh | sh
```

Download the OCR model and start the server on port `8081`:

```sh
mkdir -p models
curl -fL --retry 2 -o models/Xiaomi-OCR-0.Q3_K_M.gguf https://huggingface.co/prithivMLmods/Xiaomi-OCR-0-GGUF/resolve/main/Xiaomi-OCR-0.Q3_K_M.gguf
curl -fL --retry 2 -o models/Xiaomi-OCR-0.mmproj-bf16.gguf https://huggingface.co/prithivMLmods/Xiaomi-OCR-0-GGUF/resolve/main/Xiaomi-OCR-0.mmproj-bf16.gguf

llama serve -m models/Xiaomi-OCR-0.Q3_K_M.gguf --mmproj models/Xiaomi-OCR-0.mmproj-bf16.gguf --no-mmproj-offload -ngl 0 -t 6 -c 16384 --parallel 1 --host 127.0.0.1 --port 8081
```

Verify with `curl -f http://127.0.0.1:8081/health`.

### 3. Local semantic search (optional)

Leave `EMBEDDING_BASE_URL` blank to disable embeddings. To enable them, apply any pending migrations (`supabase migration up`), then download `embeddinggemma-2` (~731 MB) and start `llama-server` (build **b12359** or newer with multimodal `/v1/embeddings` support) on port `8082`:

```sh
mkdir -p models
base=https://huggingface.co/unsloth/embeddinggemma-2-GGUF/resolve/031f0d4b35536f69ab3509d4893c923264fcf253
curl -fL --retry 2 -o models/embeddinggemma-2-UD-Q4_K_XL.gguf "$base/embeddinggemma-2-UD-Q4_K_XL.gguf"
curl -fL --retry 2 -o models/embeddinggemma-2-mmproj-Q8_0.gguf "$base/mmproj-Q8_0.gguf"

llama-server -m models/embeddinggemma-2-UD-Q4_K_XL.gguf \
  --mmproj models/embeddinggemma-2-mmproj-Q8_0.gguf \
  --alias embeddinggemma2 --embeddings --pooling mean --embd-normalize 2 \
  -c 8192 -b 8192 -ub 8192 -np 1 -t 6 -tb 6 -ngl 0 --no-mmproj-offload \
  --offline --host 127.0.0.1 --port 8082
```

> [!IMPORTANT]
> Keep the projector enabled, set `EMBEDDING_BASE_URL=http://127.0.0.1:8082` in `.env.local`, and restart both the web app and worker. Keep this endpoint private as it receives source content.

## Running locally

Install JavaScript and Python dependencies:

```sh
bun install --frozen-lockfile
python3 -m venv .venv
.venv/bin/pip install -r processor/requirements.txt
```

Start the worker and web app in separate terminals:

```sh
# Terminal 1 — Processor worker
set -a; source .env.local; set +a
.venv/bin/python processor/worker.py
```

```sh
# Terminal 2 — Web app
bun run dev
```

Or on Linux, run `docker compose up --build` (with Supabase and the OCR server running on the host).

Visit `http://127.0.0.1:3000`, sign in, create a notebook, and upload sources.

## Tests

```sh
bun test
bun run lint
bun run build
PYTHONPATH=processor .venv/bin/python -m pytest -q processor/tests

# Optional: SQL retrieval & RLS tests against a disposable PostgreSQL DB
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/retrieval.sql
```

Optional embedding smoke benchmark (requires `ffmpeg` with `flite` and H.264). See [measured results and compatibility notes](processor/EMBEDDING_VALIDATION.md).

```sh
.venv/bin/python processor/benchmark_embeddings.py --url http://127.0.0.1:8082
```

## Notes and limitations

- **Models:** Summaries and Q&A default to `gemini-4-hydrogen` (falling back to `gemini-3.5-flash-lite` on `429`/`503`). Override with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`.
- **Notebook search:** Use **Search this notebook** in the header to find filenames, extracted PDF text, conversation titles, and user or assistant messages in the current notebook. Results open the matching PDF page, conversation message, or media timestamp when available. With embeddings enabled, a text query also finds related content in PDFs, images, audio, and video; keyword matches remain available without the embedding model.
- **Media:** Sources use 10-second audio segments plus sampled video frames and soundtrack. Uploads default to 25 MiB / 120 seconds. The separate `POST /api/notebooks/:id/search` endpoint also accepts image or audio query files up to 4 MiB / 10 seconds of audio. Chat uses hybrid retrieval for PDF text, with keyword fallback.
- **OCR:** PDF pages with fewer than 40 alphanumeric characters are sent to the local OCR server (500-page default limit). Page images are never sent to Gemini.
- **Worker:** Run a single worker; services default to `localhost` and are not intended for public exposure without proper auth/RLS verification.
