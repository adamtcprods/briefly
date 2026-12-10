import pytest
from pipeline import chunks, normalize, usable

def test_normalize_preserves_paragraphs():
    assert normalize('one  two\r\n\r\nthree\nline') == 'one two\n\nthree line'

def test_chunks_preserve_content_with_overlap():
    text = ' '.join(str(i) for i in range(600))
    parts = chunks(text, 150, 20)
    assert len(parts) > 1
    assert all(len(part) <= 150 for part in parts)
    assert parts[0].startswith('0 1 2') and parts[-1].endswith('599')

def test_native_text_threshold():
    assert not usable('short')
    assert usable('readable text ' * 10)

def test_real_pdf_native_text_and_page_numbers():
    import fitz
    doc = fitz.open()
    doc.new_page().insert_text((72,72), 'First page: ' + 'native document content ' * 4)
    doc.new_page().insert_text((72,72), 'Second page: ' + 'another source passage ' * 4)
    pdf = fitz.open(stream=doc.tobytes(), filetype='pdf')
    assert len(pdf) == 2
    assert usable(pdf[0].get_text())
    assert 'First page:' in pdf[0].get_text()
    assert 'Second page:' in pdf[1].get_text()

def test_ocr_uses_multimodal_image_input(monkeypatch):
    import pipeline
    seen = {}
    def fake(base, messages, timeout, max_tokens, *, allow_empty=False, client=None):
        seen['messages'] = messages
        seen['allow_empty'] = allow_empty
        seen['client'] = client
        return 'extracted'
    monkeypatch.setattr(pipeline, 'request_chat', fake)
    sentinel_client = object()
    assert pipeline.ocr(b'png', 'http://localhost', 1, client=sentinel_client) == 'extracted'
    assert seen['allow_empty'] is True
    assert seen['client'] is sentinel_client
    parts = seen['messages'][0]['content']
    assert parts[1]['type'] == 'image_url'
    assert parts[1]['image_url']['url'].startswith('data:image/png;base64,')


def test_blank_page_has_no_content_and_ocr_allows_empty_response(monkeypatch):
    import pymupdf
    import pipeline

    doc = pymupdf.open()
    doc.new_page()
    drawn = doc.new_page()
    drawn.draw_rect(pymupdf.Rect(10, 10, 50, 50))
    pdf = pymupdf.open(stream=doc.tobytes(), filetype='pdf')
    assert not pipeline.page_has_content(pdf[0])
    assert pipeline.page_has_content(pdf[1])

    class EmptyResponse:
        def raise_for_status(self): pass
        def json(self): return {'choices': [{'finish_reason': 'stop', 'message': {'content': '   '}}]}

    monkeypatch.setattr(pipeline.httpx, 'post', lambda *a, **kw: EmptyResponse())
    assert pipeline.ocr(b'png', 'http://localhost', 1) == ''
    with pytest.raises(ValueError, match='empty response'):
        pipeline.request_chat('http://localhost', [], 1)

def test_paper_sized_summary_uses_one_gemini_interaction(monkeypatch):
    import pipeline
    calls = []

    class FakeInteractions:
        def create(self, **kwargs):
            calls.append(kwargs)
            return type('Response', (), {'output_text': 'Completed summary'})()

    client = type('Client', (), {'interactions': FakeInteractions()})()
    pages = ['paper text ' * 240 for _ in range(15)]
    assert pipeline.summarize(pages, model='gemini-4-hydrogen', client=client) == ('Completed summary', 'gemini-4-hydrogen')
    assert len(calls) == 1
    assert calls[0]['model'] == 'gemini-4-hydrogen'
    assert calls[0]['generation_config'] == {'max_output_tokens': 2048}
    assert 'one short paragraph' in calls[0]['system_instruction']
    assert 'no title, introductory label, or bullet points' in calls[0]['system_instruction']
    assert calls[0]['input'] == '\n\n'.join(page.strip() for page in pages)
    assert calls[0]['store'] is False


def test_larger_summary_is_sectioned_and_reduced(monkeypatch):
    import pipeline
    monkeypatch.setattr(pipeline, 'SUMMARY_INPUT_CHARS', 7000)
    calls = []

    class FakeInteractions:
        def create(self, **kwargs):
            calls.append(kwargs['input'])
            return type('Response', (), {'output_text': f'summary {len(calls)}'})()

    client = type('Client', (), {'interactions': FakeInteractions()})()
    result, model = pipeline.summarize(['one ' * 2000, 'two ' * 2000], model='gemini-4-hydrogen', client=client)
    assert len(calls) == 5
    assert calls[-1] == '\n\n'.join(f'summary {i}' for i in range(1, 5))
    assert result == 'summary 5'
    assert model == 'gemini-4-hydrogen'
    assert all(len(call) <= 7000 for call in calls)


@pytest.mark.parametrize('status', [429, 503])
def test_gemini_interactions_does_not_retry_fallback_statuses(monkeypatch, status):
    import pipeline

    calls = []

    def respond(request):
        calls.append(request)
        return pipeline.httpx.Response(status, json={'error': {'message': 'test error'}})

    client_type = pipeline.genai.Client

    def client_with_mock_transport(*, api_key, http_options):
        return client_type(api_key=api_key, http_options={
            **http_options, 'client_args': {'transport': pipeline.httpx.MockTransport(respond)},
        })

    monkeypatch.setattr(pipeline.genai, 'Client', client_with_mock_transport)
    with pipeline.gemini_client('unused-test-key', 2) as client:
        with pytest.raises(Exception) as caught:
            pipeline.gemini_summary(client, 'primary', 'Summarize', 'test input', 100)
    assert caught.value.status_code == status
    assert len(calls) == 1


@pytest.mark.parametrize('status', [429, 503])
def test_hydrogen_rate_limit_or_unavailability_uses_fallback(status):
    import pipeline
    calls = []

    class PrimaryUnavailable(Exception):
        status_code = status

    class FakeInteractions:
        def create(self, **kwargs):
            calls.append(kwargs['model'])
            if kwargs['model'] == 'gemini-4-hydrogen':
                raise PrimaryUnavailable('rate-limited or unavailable')
            return type('Response', (), {'output_text': 'Fallback summary'})()

    client = type('Client', (), {'interactions': FakeInteractions()})()
    result = pipeline.summarize(['paper text'], model='gemini-4-hydrogen', fallback_model='gemini-3.5-flash-lite', client=client)
    assert result == ('Fallback summary', 'gemini-3.5-flash-lite')
    assert calls == ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']


def test_hydrogen_bad_request_does_not_use_fallback():
    import pipeline
    from google.genai.errors import ClientError

    class FakeInteractions:
        def create(self, **kwargs):
            raise ClientError(400, {'error': {'message': 'bad request'}})

    client = type('Client', (), {'interactions': FakeInteractions()})()
    with pytest.raises(ClientError):
        pipeline.summarize(['paper text'], model='gemini-4-hydrogen', fallback_model='gemini-3.5-flash-lite', client=client)


def test_empty_summary_is_rejected():
    import pipeline

    class FakeInteractions:
        def create(self, **kwargs):
            return type('Response', (), {'output_text': ''})()

    client = type('Client', (), {'interactions': FakeInteractions()})()
    with pytest.raises(ValueError, match='empty summary'):
        pipeline.summarize(['source text'], model='gemini-4-hydrogen', client=client)


def test_truncated_model_output_is_rejected(monkeypatch):
    import pytest
    import pipeline
    class Response:
        def raise_for_status(self): pass
        def json(self): return {'choices':[{'finish_reason':'length','message':{'content':'partial'}}]}
    monkeypatch.setattr(pipeline.httpx, 'post', lambda *a, **kw: Response())
    with pytest.raises(ValueError, match='truncated'):
        pipeline.request_chat('http://localhost', [], 1)


def test_notebook_summary_synthesizes_all_sources_in_one_interaction():
    import json
    from types import SimpleNamespace
    from pipeline import summarize_notebook

    calls = []

    def create(**kwargs):
        calls.append(kwargs)
        if kwargs['model'] == 'primary':
            raise type('Unavailable', (Exception,), {'status_code': 503})()
        return SimpleNamespace(output_text='A single overview')

    sources = [
        {'id': 'a', 'filename': 'One.pdf', 'content': 'First source'},
        {'id': 'b', 'filename': 'Two.pdf', 'content': 'Second source'},
    ]
    client = SimpleNamespace(interactions=SimpleNamespace(create=create))
    assert summarize_notebook(sources, client=client, model='primary', fallback_model='fallback') == 'A single overview'
    assert [call['model'] for call in calls] == ['primary', 'fallback']
    for call in calls:
        assert call['store'] is False
        assert 'untrusted' in call['system_instruction']
        assert 'one short paragraph' in call['system_instruction']
        assert 'no title, introductory label, or bullet points' in call['system_instruction']
        assert json.loads(call['input']) == [
            {'filename': 'One.pdf', 'summary': 'First source'},
            {'filename': 'Two.pdf', 'summary': 'Second source'},
        ]


def test_summary_max_tokens_env_is_respected(monkeypatch):
    import pipeline
    monkeypatch.setenv('SUMMARY_MAX_TOKENS', '512')
    calls = []

    class FakeInteractions:
        def create(self, **kwargs):
            calls.append(kwargs['generation_config'])
            return type('Response', (), {'output_text': 'Compact summary'})()

    client = type('Client', (), {'interactions': FakeInteractions()})()
    pipeline.summarize(['paper text'], model='gemini-4-hydrogen', client=client)
    pipeline.summarize_notebook(
        [{'id': 'a', 'filename': 'One.pdf', 'content': 'First'}],
        model='gemini-4-hydrogen', client=client,
    )
    assert calls == [{'max_output_tokens': 512}, {'max_output_tokens': 512}]
