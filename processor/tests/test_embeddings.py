import json
import math

import httpx
import pytest

from embeddings import DIMENSIONS, MAX_TEXT_BYTES, MODEL, Embedder, EmbeddingError


# Mock the current llama.cpp protocol here; these tests do not verify a live server.
BASE_URL = 'https://embedding.test'
PATH = '/v1/embeddings'
PASSAGE_PREFIX = 'title: none | text: '
QUERY_PREFIX = 'task: search result | query: '
MEDIA_CASES = [
    ('image', b'\xff\xd8\xff\x00', {'content': [{'type': 'image_url', 'image_url': {
        'url': 'data:image/jpeg;base64,/9j/AA==',
    }}]}),
    ('audio', b'\x00\xff\x80', {'content': [{'type': 'input_audio', 'input_audio': {
        'data': 'AP+A', 'format': 'wav',
    }}]}),
]


def _vector(*leading):
    return [*leading, *([0] * (DIMENSIONS - len(leading)))]


def _response(*vectors):
    return {'model': MODEL, 'data': [{'index': i, 'embedding': v} for i, v in enumerate(vectors)]}


def _client(respond):
    return httpx.Client(transport=httpx.MockTransport(respond))


def _assert_request(request, inputs):
    assert request.method == 'POST'
    assert str(request.url) == BASE_URL + PATH
    assert json.loads(request.content) == {'model': MODEL, 'encoding_format': 'float', 'input': inputs}


def test_passage_batch_reorders_and_normalizes_vectors():
    payload = _response(_vector(3, 4), _vector(0, -9))
    payload['data'].reverse()

    def respond(request):
        _assert_request(request, [PASSAGE_PREFIX + 'first', PASSAGE_PREFIX + 'second'])
        return httpx.Response(200, json=payload)

    with _client(respond) as client:
        first, second = Embedder(client, BASE_URL + '/').passages(['first', 'second'])
    assert first == pytest.approx(_vector(0.6, 0.8))
    assert second == _vector(0, -1)
    assert [math.hypot(*v) for v in (first, second)] == pytest.approx([1, 1])


@pytest.mark.parametrize(('method', 'prefix'), [('passages', PASSAGE_PREFIX), ('query', QUERY_PREFIX)])
def test_text_byte_cap_preserves_codepoint_boundary(method, prefix):
    short = 'a' * (MAX_TEXT_BYTES - 1)
    text = short + '界' + 'tail'

    def respond(request):
        _assert_request(request, [prefix + short])
        return httpx.Response(200, json=_response(_vector(7)))

    with _client(respond) as client:
        embedder = Embedder(client, BASE_URL)
        result = embedder.query(text) if method == 'query' else embedder.passages([text])[0]
    assert result == _vector(1)


@pytest.mark.parametrize(('method', 'data', 'expected'), MEDIA_CASES, ids=['image', 'audio'])
def test_native_media_request(method, data, expected):
    def respond(request):
        _assert_request(request, [expected])
        return httpx.Response(200, json=_response(_vector(-12)))

    with _client(respond) as client:
        assert getattr(Embedder(client, BASE_URL), method)(data) == _vector(-1)


@pytest.mark.parametrize('problem', ['model', 'count', 'index', 'duplicate', 'dimension', 'zero', 'bool', 'nan'])
def test_rejects_incompatible_embedding_response(problem):
    payload = _response(_vector(1), _vector(2))
    rows = payload['data']
    if problem == 'model':
        payload['model'] = 'not-the-model'
    elif problem == 'count':
        rows.pop()
    elif problem == 'index':
        rows[1]['index'] = 3
    elif problem == 'duplicate':
        rows[1]['index'] = 0
    else:
        rows[1]['embedding'] = {
            'dimension': [1] * (DIMENSIONS - 1), 'zero': _vector(0),
            'bool': _vector(True), 'nan': _vector(float('nan')),
        }[problem]

    # Send the literal NaN in the mock response, which httpx's json= encoder rejects.
    with _client(lambda _: httpx.Response(200, content=json.dumps(payload))) as client:
        with pytest.raises(EmbeddingError, match='Expected .* embeddings'):
            Embedder(client, BASE_URL).passages(['alpha', 'beta'])


def test_rejects_non_json_response():
    with _client(lambda _: httpx.Response(200, text='not JSON')) as client:
        with pytest.raises(EmbeddingError):
            Embedder(client, BASE_URL).query('alpha')


@pytest.mark.parametrize('problem', ['status', 'timeout'])
def test_http_errors_do_not_expose_input_or_upstream_body(problem):
    source_text = 'private mock request text'
    error_text = 'private mock upstream error with echoed ' + source_text

    def respond(request):
        if problem == 'timeout':
            raise httpx.ReadTimeout(error_text, request=request)
        return httpx.Response(422, text=error_text)

    pattern = r'HTTP 422' if problem == 'status' else 'unavailable or timed out'
    with _client(respond) as client:
        with pytest.raises(EmbeddingError, match=pattern) as caught:
            Embedder(client, BASE_URL).query(source_text)
    assert source_text not in str(caught.value)
    assert error_text not in str(caught.value)
    assert caught.value.__suppress_context__
