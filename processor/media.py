"""Bounded, local decoding into the native image/audio inputs of the encoder."""
from collections.abc import Iterator
from dataclasses import dataclass
import io
import json
import math
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import wave


AUDIO_RATE = 16_000
AUDIO_SECONDS = 10
VIDEO_FRAME_SECONDS = 5
MAX_IMAGE_SIDE = 768
MIME_FORMAT = {
    'image/jpeg': 'jpeg_pipe', 'image/png': 'png_pipe',
    'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'video/mp4': 'mov',
}


class MediaError(ValueError):
    """Unsupported, malformed, or oversized media."""


@dataclass(frozen=True)
class MediaPart:
    kind: str
    modality: str
    data: bytes
    start_ms: int | None = None
    end_ms: int | None = None


def media_type(data: bytes) -> str | None:
    if data.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if data.startswith(b'RIFF') and data[8:12] == b'WAVE':
        return 'audio/wav'
    if data.startswith(b'ID3') or (len(data) >= 2 and data[0] == 0xff and data[1] & 0xe6 == 0xe2):
        return 'audio/mpeg'
    if len(data) >= 12 and data[4:8] == b'ftyp':
        return 'video/mp4'
    return None


def _run(program: str, args: list[str], *, timestamps: bool = False) -> subprocess.CompletedProcess[bytes]:
    logs = ['-v', 'info', '-hide_banner', '-nostats'] if timestamps else ['-v', 'error']
    try:
        return subprocess.run([program, *logs, *args], stdin=subprocess.DEVNULL,
                              capture_output=True, check=True, timeout=30)
    except FileNotFoundError:
        raise RuntimeError('Install ffmpeg and ffprobe to index media') from None
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise MediaError('Could not decode media within the processing limits') from None


def _finite(value) -> float | None:
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (ValueError, TypeError):
        return None


def _check_dimensions(video):
    width, height = video.get('width', 0), video.get('height', 0)
    if not 0 < width <= 8192 or not 0 < height <= 8192 or width * height > 33_554_432:
        raise MediaError('Image or video dimensions exceed the processing limits')


def _first_timestamp(logs: bytes, filter_name: bytes) -> float:
    match = re.search(rb'^\[Parsed_' + filter_name + rb'_\d+ @ [^\]]+\]\s+n:\s*0\s+pts:\s*-?\d+\s+pts_time:(\S+)',
                      logs, re.MULTILINE)
    timestamp = _finite(match[1]) if match else None
    if timestamp is None:
        raise MediaError('Could not determine the decoded media timestamp')
    return timestamp


def _track_end(stream: dict, origin: float, duration: float) -> float:
    start = _finite(stream.get('start_time'))
    length = _finite(stream.get('duration'))
    if length is None or length <= 0:
        return duration
    return max(0, min(duration, (origin if start is None else start) - origin + length))


def _jpeg(source: list[str], stream: int) -> bytes:
    scale = (f"scale=w='min(iw,{MAX_IMAGE_SIDE})':h='min(ih,{MAX_IMAGE_SIDE})'"
             ':force_original_aspect_ratio=decrease:out_range=pc')
    return _run('ffmpeg', [
        '-nostdin', '-threads', '1', '-filter_threads', '1', *source,
        '-map', f'0:{stream}', '-frames:v', '1', '-vf', scale,
        '-an', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-threads', '1',
        '-fps_mode', 'passthrough', '-f', 'image2pipe', 'pipe:1',
    ]).stdout


def _video_frames(source: list[str], stream: int, directory: Path, duration: float) -> Iterator[tuple[bytes, float]]:
    # Decode once and pick the first frame, then each first frame at or past the next 5s boundary.
    select = f"select='isnan(prev_selected_t)+gte(t\\,(floor(max(0\\,prev_selected_t)/{VIDEO_FRAME_SECONDS})+1)*{VIDEO_FRAME_SECONDS})'"
    scale = (f"scale=w='min(iw,{MAX_IMAGE_SIDE})':h='min(ih,{MAX_IMAGE_SIDE})'"
             ':force_original_aspect_ratio=decrease:out_range=pc')
    out_dir = directory / 'frames'
    out_dir.mkdir(exist_ok=True)
    result = _run('ffmpeg', [
        '-nostdin', '-threads', '1', '-filter_threads', '1', '-copyts', '-start_at_zero',
        *source, '-map', f'0:{stream}', '-vf', f'{select},{scale},showinfo=checksum=0',
        '-fps_mode', 'vfr', '-an', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-threads', '1',
        str(out_dir / 'frame_%06d.jpg'),
    ], timestamps=True)
    matches = re.findall(rb'^\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*\d+\s+pts:\s*-?\d+\s+pts_time:(\S+)',
                         result.stderr, re.MULTILINE)
    files = sorted(out_dir.glob('frame_*.jpg'))
    if len(files) != len(matches):
        raise MediaError('Could not align extracted video frame timestamps')
    for frame_file, raw_ts in zip(files, matches):
        timestamp = _finite(raw_ts)
        if timestamp is None:
            raise MediaError('Could not determine the decoded media timestamp')
        if timestamp >= duration:
            break
        yield frame_file.read_bytes(), max(0.0, timestamp)


def _audio(source: list[str], stream: dict, end: float, limit: int, kind: str) -> Iterator[MediaPart]:
    # Keep gaps in the source timeline and drop decoded padding past the track end.
    # Report only the first resampled timestamp so stderr does not grow with the clip.
    filters = (f'aresample={AUDIO_RATE}:async=1,atrim=start=0:end={end:.6f},asplit[pcm][first];'
               "[first]aselect='not(n)',ashowinfo,anullsink;[pcm]anull")
    result = _run('ffmpeg', [
        '-nostdin', '-threads', '1', '-filter_threads', '1', '-copyts', '-start_at_zero',
        *source, '-map', f"0:{stream['index']}", '-af', filters,
        '-t', str(limit), '-vn', '-ac', '1', '-ar', str(AUDIO_RATE), '-f', 's16le', 'pipe:1',
    ], timestamps=True)
    pcm = result.stdout
    if not pcm:
        raise MediaError('The audio track has no decodable samples')
    step = AUDIO_RATE * AUDIO_SECONDS * 2
    offset = max(0, round(_first_timestamp(result.stderr, b'ashowinfo') * 1000))
    for i in range(0, len(pcm), step):
        samples = pcm[i:i + step]
        result = io.BytesIO()
        with wave.open(result, 'wb') as output:
            output.setparams((1, 2, AUDIO_RATE, 0, 'NONE', 'not compressed'))
            output.writeframes(samples)
        start = offset + i // step * AUDIO_SECONDS * 1000
        yield MediaPart(kind, 'audio', result.getvalue(), start, start + round(len(samples) * 1000 / (AUDIO_RATE * 2)))


def media_parts(data: bytes, mime: str, duration_limit: int) -> Iterator[MediaPart]:
    if mime not in MIME_FORMAT or media_type(data) != mime:
        raise MediaError('The file does not match a supported media format')
    with TemporaryDirectory(prefix='briefly-media-') as dirname:
        path = Path(dirname, 'source')
        path.write_bytes(data)
        # Force the expected demuxer, allow no network, and leave MOV external references disabled.
        options = ['-protocol_whitelist', 'file,pipe', '-f', MIME_FORMAT[mime]]
        if mime == 'video/mp4':
            # The default analysis stops after about five seconds, before some tracks begin.
            options += ['-analyzeduration', str(duration_limit * 1_000_000)]
        probe = json.loads(_run('ffprobe', [*options, '-show_entries',
                           'format=duration,start_time:stream=index,codec_type,width,height,duration,start_time:stream_disposition=attached_pic',
                           '-of', 'json', str(path)]).stdout)
        streams = probe.get('streams', [])
        source = [*options, '-i', str(path)]
        video = next((s for s in streams if s.get('codec_type') == 'video' and not s.get('disposition', {}).get('attached_pic')), None)
        audio = next((s for s in streams if s.get('codec_type') == 'audio'), None)
        if mime.startswith('image/'):
            if video is None:
                raise MediaError('No image was found')
            _check_dimensions(video)
            jpeg = _jpeg(source, video['index'])
            if not jpeg:
                raise MediaError('The image has no decodable pixels')
            yield MediaPart('image', 'image', jpeg)
            return
        fmt = probe.get('format', {})
        duration = _finite(fmt.get('duration'))
        if duration is None or not 0 < duration <= duration_limit:
            raise MediaError(f'Audio and video must have a known duration of at most {duration_limit} seconds')
        origin = _finite(fmt.get('start_time')) or 0.0
        if mime == 'video/mp4':
            if video is None:
                raise MediaError('MP4 must contain a video track')
            _check_dimensions(video)
            extracted = 0
            for jpeg, timestamp in _video_frames(source, video['index'], Path(dirname), duration):
                if not jpeg:
                    continue
                extracted += 1
                yield MediaPart('video_frame', 'image', jpeg, start_ms=round(timestamp * 1000))
            if not extracted:
                raise MediaError('The video has no decodable frames')
        elif audio is None:
            raise MediaError('No audio track was found')
        if audio is not None:
            yield from _audio(source, audio, _track_end(audio, origin, duration), duration_limit,
                              'video_audio' if mime == 'video/mp4' else 'audio')
