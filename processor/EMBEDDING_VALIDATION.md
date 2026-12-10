# EmbeddingGemma 2 validation

Tested the exact Unsloth `UD-Q4_K_XL` GGUF and `mmproj-Q8_0.gguf` from revision `031f0d4b35536f69ab3509d4893c923264fcf253` on llama.cpp **b12359** (`b1b770d90`), FFmpeg 8.1.2, and an Intel Core i5-12400 with six inference threads, no GPU. The launch settings are in the [README](../README.md#3-local-semantic-search-optional).

## Inference and resource use

One warmed, sequential run of `python processor/benchmark_embeddings.py --pid <llama-server-pid>`:

| Request | Samples | Median | Max |
| --- | ---: | ---: | ---: |
| Text query | 8 | 14.7 ms | 16.2 ms |
| Batch of four short text passages | 1 | 68.3 ms | 68.3 ms |
| Image | 4 | 688 ms | 878 ms |
| Spoken audio | 4 | 272 ms | 293 ms |
| Sampled video frame | 4 | 639 ms | 675 ms |
| Segment of video soundtrack | 2 | 239 ms | 242 ms |

llama-server used **0.94 GiB peak RSS** in this run. A separate stress run with an 8,192-token text request reached **2.37 GiB peak RSS**; that request took about 20 s. These figures exclude the worker, database, web app, and OCR server. A separate request using a resized 768 px JPEG took 3.1 s end to end through the actual worker handler; an exact 10 s mono WAV took 0.58 s.

## Retrieval and compatibility

- All 20 expected matches ranked first (MRR 1.0): text→text, text→image, text→audio, and audio→text each 4/4; image→video frame and audio→video audio each 2/2. The unrelated text probe's maximum cosine was 0.568; matching text pairs scored 0.753–0.817. These are synthetic paraphrases, shapes, and spoken samples, not a quality estimate for real notebooks or a calibration of the chat similarity cutoff.
- `/v1/embeddings` with the projector returned finite, unit-length 768-dimensional vectors for text, images, WAV, mixed content, and a short native MP4. The [Unsloth tutorial](https://unsloth.ai/docs/models/embeddinggemma-2) is text-only. Its `--no-mmproj` flag disables media; the runtime's `dimensions` argument did not change the response width. llama.cpp warned that audio support is experimental.
- Native MP4 took about 7.1 s median for a 2 s synthetic clip at the server's default 4 fps; this did not verify soundtrack extraction. Briefly indexes timestamped video frames and soundtrack segments as separate image and audio entries. The benchmark recovered frames at 0 and 5 seconds and clipped the audio intervals to their actual lengths.
- The actual worker handler accepted authorized text, JPEG, and 10 s WAV and rejected missing authorization, 11 s WAV and MP4 queries. The running web route rejected unauthenticated notebook searches. PostgreSQL 18/pgvector 0.8.6 tests used disposable databases to verify retrieval, model-space isolation, citation metadata, queueing, upgrades, and RLS. Authenticated browser-to-Supabase flows still need verification on a configured deployment.
