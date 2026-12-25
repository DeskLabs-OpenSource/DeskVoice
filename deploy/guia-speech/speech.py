"""Serviço local e privado: PCM16 mono 8 kHz <-> texto pt-BR.
Nenhuma gravação em disco, nenhuma chamada de rede para inferência.
"""
import audioop
import base64
import io
import json
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel
from piper_tts import PiperVoice

# Modelo carregado antes de aceitar requisições; CPU e memória limitadas.
WHISPER = WhisperModel("/models/whisper", device="cpu", compute_type="int8",
                       cpu_threads=2, num_workers=1, local_files_only=True)
PIPER = PiperVoice.load("/models/pt_BR-cadu-medium.onnx")
STT_LOCK = threading.Lock()
TTS_LOCK = threading.Lock()

def vocabulary_header(encoded):
    if not encoded:
        return None
    if len(encoded) > 4096:
        raise ValueError("vocabulário muito longo")
    terms = json.loads(base64.b64decode(encoded, validate=True))
    if not isinstance(terms, list) or len(terms) > 50:
        raise ValueError("vocabulário inválido")
    for term in terms:
        if (not isinstance(term, str) or not 0 < len(term) <= 60
                or any(ord(c) < 32 or 127 <= ord(c) <= 159 or c in "<>" for c in term)):
            raise ValueError("termo inválido")
    return ", ".join(terms) if terms else None

def transcribe(pcm, hotwords=None):
    with io.BytesIO() as wav:
        with wave.open(wav, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(8000)
            out.writeframes(pcm)
        wav.seek(0)
        with STT_LOCK:
            segments, _ = WHISPER.transcribe(
                wav, language="pt", beam_size=1, condition_on_previous_text=False,
                hotwords=hotwords,
                vad_filter=True, vad_parameters={"min_silence_duration_ms": 350},
            )
            return " ".join(s.text.strip() for s in segments).strip()

def synthesize(text):
    with io.BytesIO() as wav:
        with TTS_LOCK:
            with wave.open(wav, "wb") as out:
                PIPER.synthesize_wav(text, out)
        wav.seek(0)
        with wave.open(wav, "rb") as src:
            if src.getnchannels() != 1 or src.getsampwidth() != 2:
                raise ValueError("formato inesperado")
            return audioop.ratecv(src.readframes(src.getnframes()), 2, 1,
                                  src.getframerate(), 8000, None)[0]

class Handler(BaseHTTPRequestHandler):
    # Nada da fala ou do texto de quem ligou aparece em logs.
    def log_message(self, *_):
        pass

    def reply(self, status, mime, content):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, "application/json", b'{"ready":true}')
        else:
            self.reply(404, "application/json", b'{}')

    def do_POST(self):
        if self.path not in ("/transcribe", "/synthesize"):
            self.reply(404, "application/json", b'{}')
            return
        limit = 320000 if self.path == "/transcribe" else 16000
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= limit:
                self.reply(413, "application/json", b'{}')
                return
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError("corpo incompleto")
            if self.path == "/transcribe":
                if len(data) % 2:
                    raise ValueError("PCM inválido")
                text = transcribe(data, vocabulary_header(self.headers.get("X-Guia-Vocabulary", "")))
                self.reply(200, "application/json", json.dumps({"text": text}).encode())
            else:
                text = json.loads(data)["text"]
                if not isinstance(text, str) or not 0 < len(text) <= 1500:
                    raise ValueError("texto inválido")
                self.reply(200, "application/octet-stream", synthesize(text))
        except (ValueError, KeyError, TypeError):
            self.reply(400, "application/json", b'{}')
        except Exception:
            print("Falha ao processar voz local", flush=True)
            self.reply(500, "application/json", b'{}')

if __name__ == "__main__":
    print("Guia Mais: Whisper e Piper carregados", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
