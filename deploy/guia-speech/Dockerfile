FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254
ENV HF_HUB_DISABLE_XET=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir faster-whisper==1.2.1 piper-tts==1.9.2
WORKDIR /app
RUN mkdir -p /models && python -c "from faster_whisper.utils import download_model; download_model('base', output_dir='/models/whisper')"
RUN python -c "import urllib.request, pathlib; base='https://huggingface.co/rhasspy/piper-voices/resolve/cf910fb59f1d79ab3b625a63993a108751c6c25d/pt/pt_BR/cadu/medium/pt_BR-cadu-medium.onnx'; p=pathlib.Path('/models/pt_BR-cadu-medium.onnx'); urllib.request.urlretrieve(base, p); urllib.request.urlretrieve(base+'.json', str(p)+'.json')"
ENV HF_HUB_OFFLINE=1
COPY speech.py /app/speech.py
USER 65534:65534
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=3).read()"]
CMD ["python", "/app/speech.py"]
