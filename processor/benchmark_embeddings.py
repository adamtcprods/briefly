"""Small, synthetic quality and latency smoke benchmark (no external data/services)."""
import argparse
import json
import math
from pathlib import Path
from statistics import median
import subprocess
import tempfile
from time import perf_counter

import httpx

from embeddings import DIMENSIONS, Embedder
from media import media_parts


TEXT = [
    ('space', 'NASA engineers guide a robotic rover across the rocky surface of Mars.'),
    ('ocean', 'Coral reefs shelter many tropical fish and thrive in clear waters near the equator.'),
    ('solar', 'Photovoltaic panels on a roof turn sunlight into electricity for the house.'),
    ('bread', 'Bakers let sourdough rise overnight and bake the dough in a hot oven.'),
]
QUERIES = [
    ('space', 'What machine explores terrain on the red planet?'),
    ('ocean', 'Where can aquatic animals find refuge in a tropical marine ecosystem?'),
    ('solar', 'How does a home generate power from sunshine?'),
    ('bread', 'How do you make a fermented loaf?'),
]
SHAPES = [
    ('red', 'a large red square in the middle of a white background', 'x=30:y=30:w=132:h=132:color=red'),
    ('blue', 'a blue horizontal stripe against white', 'x=12:y=77:w=168:h=38:color=blue'),
    ('green', 'a thin green vertical stripe against white', 'x=78:y=12:w=36:h=168:color=green'),
    ('yellow', 'a solid yellow rectangle at the bottom of a white picture', 'x=12:y=123:w=168:h=60:color=yellow'),
]


def ffmpeg(*args):
    return subprocess.check_output(['ffmpeg', '-v', 'error', '-filter_threads', '1', *args])


def visual(box: str, duration=1):
    return f'color=c=white:s=192x192:r=4:d={duration},drawbox={box}:t=fill'


def score(queries, candidates):
    ranked = []
    for label, vector in queries:
        distances = [(key, sum(a * b for a, b in zip(vector, item))) for key, item in candidates]
        distances.sort(key=lambda entry: entry[1], reverse=True)
        rank = next(i for i, item in enumerate(distances, 1) if item[0] == label)
        ranked.append({'expected': label, 'rank': rank, 'cosines': [(key, round(value, 6)) for key, value in distances]})
    return {'top1': sum(item['rank'] == 1 for item in ranked), 'n': len(ranked),
            'mrr': round(sum(1 / item['rank'] for item in ranked) / len(ranked), 3), 'rows': ranked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:8082')
    parser.add_argument('--pid', type=int, help='Local llama-server PID for Linux RSS/HWM')
    args = parser.parse_args()
    timing = {}

    def timed(label, fn, value):
        start = perf_counter()
        vector = fn(value)
        timing.setdefault(label, []).append(1000 * (perf_counter() - start))
        assert len(vector) == DIMENSIONS and math.isclose(math.hypot(*vector), 1.0, abs_tol=1e-6)
        return vector

    with httpx.Client(timeout=60, trust_env=False) as client, tempfile.TemporaryDirectory() as folder:
        embedder = Embedder(client, args.url)
        embedder.query('warm up')
        start = perf_counter()
        text = dict(zip((key for key, _ in TEXT), embedder.passages([text for _, text in TEXT])))
        timing['text_document_batch_4'] = [1000 * (perf_counter() - start)]
        query = {key: timed('text_query', embedder.query, value) for key, value in QUERIES}
        image, visual_query, audio, video = {}, {}, {}, []
        for key, description, box in SHAPES:
            png = ffmpeg('-f', 'lavfi', '-i', visual(box), '-frames:v', '1', '-c:v', 'png', '-threads:v', '1', '-f', 'image2pipe', '-')
            part, = media_parts(png, 'image/png', 10)
            image[key] = timed('image', embedder.image, part.data)
            visual_query[key] = timed('text_query', embedder.query, description)
        for key, passage in TEXT:
            wav_path = Path(folder, f'{key}.wav')
            # Requires the ffmpeg flite filter (the production decoder does not).
            ffmpeg('-f', 'lavfi', '-i', f"flite=text='{passage}':voice=slt", '-ar', '16000', str(wav_path))
            part, = media_parts(wav_path.read_bytes(), 'audio/wav', 10)
            audio[key] = timed('audio', embedder.audio, part.data)
        for key, passage in TEXT[:2]:
            shape = SHAPES[0] if key == 'space' else SHAPES[1]
            mp4 = Path(folder, f'{key}.mp4')
            ffmpeg('-f', 'lavfi', '-i', visual(shape[2], 6), '-f', 'lavfi', '-i', f"flite=text='{passage}':voice=awb",
                   '-c:v', 'libx264', '-threads:v', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(mp4))
            for part in media_parts(mp4.read_bytes(), 'video/mp4', 10):
                name = 'video_frame' if part.modality == 'image' else 'video_audio'
                vector = timed(name, embedder.image if part.modality == 'image' else embedder.audio, part.data)
                video.append((shape[0] if part.modality == 'image' else key, part, vector))
        image_part = [(key, image[key]) for key in ('red', 'blue')]
        audio_part = [(key, audio[key]) for key in ('space', 'ocean')]
        retrieval = dict(
            text_to_text=score(query.items(), list(text.items())),
            text_to_image=score(visual_query.items(), list(image.items())),
            text_to_audio=score(query.items(), list(audio.items())),
            audio_to_text=score(audio.items(), list(text.items())),
            image_to_video_frame=score(image_part, [(label, v) for label, part, v in video if part.modality == 'image']),
            audio_to_video_audio=score(audio_part, [(label, v) for label, part, v in video if part.modality == 'audio']),
        )
        unrelated = embedder.query('How do you replace the battery in a quartz wristwatch?')
        negative_max = max(sum(a * b for a, b in zip(unrelated, v)) for v in text.values())
    result = {
        'dimensions': DIMENSIONS, 'retrieval': retrieval, 'unrelated_text_max_cosine': round(negative_max, 4),
        'inference_ms': {k: {'n': len(v), 'median': round(median(v), 1), 'max': round(max(v), 1)} for k, v in timing.items()},
        'video_parts': [{'label': k, 'kind': part.kind, 'start_ms': part.start_ms, 'end_ms': part.end_ms} for k, part, _ in video],
    }
    if args.pid:
        result['server_memory'] = {line.split(':')[0]: line.split(':')[1].strip()
                                   for line in Path(f'/proc/{args.pid}/status').read_text().splitlines()
                                   if line.startswith(('VmRSS:', 'VmHWM:'))}
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
