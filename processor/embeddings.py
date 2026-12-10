"""EmbeddingGemma 2's pinned llama.cpp protocol and vector space."""
import base64
import math

import httpx


SPACE = 'embeddinggemma-2-ud-q4-k-xl-mean-v1'
MODEL = 'embeddinggemma2'  # llama-server --alias
DIMENSIONS = 768
# Leave room for task prefixes and special tokens in the documented 8192-token slot.
MAX_TEXT_BYTES = 6_000


def _bound_text(text: str) -> str:
    return text.encode('utf-8')[:MAX_TEXT_BYTES].decode('utf-8', 'ignore')


class EmbeddingError(RuntimeError):
    """An unavailable or incompatible llama.cpp endpoint."""


class Embedder:
    def __init__(self, client: httpx.Client, base: str):
        self.client = client
        self.base = base.rstrip('/')

    def _embed(self, inputs: list) -> list[list[float]]:
        try:
            response = self.client.post(self.base + '/v1/embeddings', json={
                'model': MODEL, 'encoding_format': 'float', 'input': inputs,
            })
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            # Do not log the request, base64 media, or an upstream response that may echo it.
            raise EmbeddingError(f'Embedding server rejected input (HTTP {exc.response.status_code}); check the model and projector setup') from None
        except httpx.RequestError:
            raise EmbeddingError('Embedding server is unavailable or timed out') from None

        try:
            payload = response.json()
            if payload['model'] != MODEL or len(payload['data']) != len(inputs):
                raise ValueError('Wrong model or batch size')
            rows = sorted(payload['data'], key=lambda row: row['index'])
            if [row['index'] for row in rows] != list(range(len(inputs))):
                raise ValueError('Invalid batch indices')
            vectors = []
            for row in rows:
                vector = row['embedding']
                if not isinstance(vector, list) or len(vector) != DIMENSIONS or not all(
                    type(value) in (float, int) and math.isfinite(value) for value in vector
                ):
                    raise ValueError('Wrong embedding shape')
                norm = math.hypot(*vector)
                if not math.isfinite(norm) or norm <= 0:
                    raise ValueError('Invalid norm')
                vectors.append([value / norm for value in vector])
            return vectors
        except (KeyError, TypeError, ValueError, OverflowError):
            raise EmbeddingError(f'Expected {DIMENSIONS}-dimensional embeddings from {MODEL}') from None

    def passages(self, texts: list[str]) -> list[list[float]]:
        # A UTF-8 byte cap also bounds fallback tokens for unusual/no-space scripts.
        # Full canonical text is still stored and used for lexical search and citations.
        return self._embed(['title: none | text: ' + _bound_text(text) for text in texts])

    def query(self, text: str) -> list[float]:
        return self._embed(['task: search result | query: ' + _bound_text(text)])[0]

    def image(self, jpeg: bytes) -> list[float]:
        encoded = base64.b64encode(jpeg).decode('ascii')
        return self._embed([{'content': [{'type': 'image_url', 'image_url': {
            'url': 'data:image/jpeg;base64,' + encoded,
        }}]}])[0]

    def audio(self, wav: bytes) -> list[float]:
        encoded = base64.b64encode(wav).decode('ascii')
        return self._embed([{'content': [{'type': 'input_audio', 'input_audio': {
            'data': encoded, 'format': 'wav',
        }}]}])[0]
