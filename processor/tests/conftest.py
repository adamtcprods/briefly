import shutil
import subprocess

import pytest


@pytest.fixture
def make_media(tmp_path):
    if not all(shutil.which(tool) for tool in ('ffmpeg', 'ffprobe')):
        pytest.skip('media integration tests require ffmpeg and ffprobe')

    def make(name, *args):
        path = tmp_path / name
        subprocess.run(
            ['ffmpeg', '-v', 'error', '-nostdin', '-filter_threads', '1', *args, str(path)],
            capture_output=True, check=True, timeout=30,
        )
        return path.read_bytes()

    return make


@pytest.fixture
def video_with_audio(make_media):
    # The video track begins at 7 s, but the audio starts at the container origin.
    return make_media(
        'with-audio.mp4',
        '-itsoffset', '7', '-f', 'lavfi', '-i', 'testsrc2=s=80x40:r=2:d=4',
        '-f', 'lavfi', '-i', 'sine=d=12', '-c:v', 'mpeg4', '-c:a', 'aac',
    )
