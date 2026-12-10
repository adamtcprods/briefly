import io
import wave

import fitz
import pytest

import media
from media import MediaError, media_parts, media_type


def _read_wav(part):
    with wave.open(io.BytesIO(part.data), 'rb') as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, 16_000)
        count = wav.getnframes()
        pcm = wav.readframes(count)
        assert len(pcm) == 2 * count
        return count, pcm


@pytest.mark.parametrize(('extension', 'mime'), [('png', 'image/png'), ('jpg', 'image/jpeg')])
def test_image_is_a_bounded_jpeg(make_media, extension, mime):
    data = make_media(f'image.{extension}', '-f', 'lavfi', '-i', 'color=blue:s=960x480',
                      '-frames:v', '1', '-threads', '1')
    assert media_type(data) == mime
    part, = media_parts(data, mime, 1)
    assert (part.kind, part.modality, part.start_ms, part.end_ms) == ('image', 'image', None, None)
    assert media_type(part.data) == 'image/jpeg'
    image = fitz.Pixmap(part.data)
    assert (image.width, image.height) == (768, 384)


@pytest.mark.parametrize(('extension', 'mime'), [('wav', 'audio/wav'), ('mp3', 'audio/mpeg')])
def test_audio_is_mono_16khz_and_chunked(make_media, extension, mime):
    data = make_media(f'audio.{extension}', '-f', 'lavfi', '-i', 'sine=d=11.25:r=22050', '-ac', '2')
    assert media_type(data) == mime
    parts = list(media_parts(data, mime, 12))
    assert [(p.kind, p.modality, p.start_ms, p.end_ms) for p in parts] == [
        ('audio', 'audio', 0, 10_000), ('audio', 'audio', 10_000, 11_250),
    ]
    for part, expected in zip(parts, [160_000, 20_000]):
        count, pcm = _read_wav(part)
        assert count == pytest.approx(expected, abs=1)  # resampling may round by a sample
        assert any(pcm)


def test_sparse_silent_video_uses_actual_frame_times_not_seek_targets(make_media):
    data = make_media('silent.mp4', '-f', 'lavfi', '-i', 'testsrc2=s=80x40:r=1/3:d=12',
                      '-c:v', 'mpeg4', '-output_ts_offset', '2')
    # PTS 2, 5, 8, 11 on disk; the playback timeline begins at 2 on disk.
    # Seeking to playback 5 lands on playback 6; seeking to 10 finds no frame.
    parts = list(media_parts(data, 'video/mp4', 15))
    assert [(p.kind, p.modality, p.start_ms, p.end_ms) for p in parts] == [
        ('video_frame', 'image', 0, None), ('video_frame', 'image', 6000, None),
    ]
    assert parts[0].data != parts[1].data
    for part in parts:
        assert media_type(part.data) == 'image/jpeg'
        image = fitz.Pixmap(part.data)
        assert (image.width, image.height) == (80, 40)


def test_video_with_audio_keeps_late_frames_and_trims_aac_padding(video_with_audio):
    parts = list(media_parts(video_with_audio, 'video/mp4', 12))
    assert [(p.kind, p.modality, p.start_ms, p.end_ms) for p in parts] == [
        ('video_frame', 'image', 7000, None), ('video_frame', 'image', 10_000, None),
        ('video_audio', 'audio', 0, 10_000), ('video_audio', 'audio', 10_000, 12_000),
    ]
    assert [_read_wav(p)[0] for p in parts[2:]] == [160_000, 32_000]


def test_delayed_video_audio_keeps_its_offset_and_internal_gap(make_media):
    data = make_media(
        'gapped.mp4', '-f', 'lavfi', '-i', 'testsrc2=s=80x40:r=2:d=10',
        '-f', 'lavfi', '-i', 'sine=d=7',
        '-af', r'aselect=not(between(t\,4\,6)),asetpts=PTS+2/TB', '-c:v', 'mpeg4', '-c:a', 'aac',
    )
    audio, = [p for p in media_parts(data, 'video/mp4', 10) if p.kind == 'video_audio']
    assert audio.start_ms == pytest.approx(2000, abs=25)  # encoder priming varies
    assert audio.end_ms == pytest.approx(9000, abs=30)
    _, pcm = _read_wav(audio)
    # Playback ~7 s (5 s into the track) is inside the dropped two-second interval.
    assert not any(pcm[5 * 32_000: 5 * 32_000 + 3200])
    assert any(pcm[3 * 32_000: 3 * 32_000 + 3200])


def test_media_duration_is_checked_before_decoding(make_media, monkeypatch):
    data = make_media('long.wav', '-f', 'lavfi', '-i', 'sine=d=2')
    run = media._run
    programs = []

    def record(program, *args, **kwargs):
        programs.append(program)
        return run(program, *args, **kwargs)

    monkeypatch.setattr(media, '_run', record)
    with pytest.raises(MediaError, match='duration of at most 1 seconds'):
        list(media_parts(data, 'audio/wav', 1))
    assert programs == ['ffprobe']


def test_oversized_image_is_rejected(make_media):
    data = make_media('wide.png', '-f', 'lavfi', '-i', 'color=blue:s=8194x4',
                      '-frames:v', '1', '-threads', '1')
    with pytest.raises(MediaError, match='dimensions'):
        list(media_parts(data, 'image/png', 1))


def test_mismatched_and_malformed_media_are_rejected(make_media):
    png_header = b'\x89PNG\r\n\x1a\n'
    with pytest.raises(MediaError, match='does not match'):
        list(media_parts(png_header, 'image/jpeg', 1))
    with pytest.raises(MediaError):
        list(media_parts(png_header, 'image/png', 1))
