# Abdullah AI Video Studio — backend image
# Node 22 (node:sqlite is built in; no native build step needed),
# FFmpeg + fonts for captions.
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      fonts-noto-core \
      fonts-dejavu-core \
      ca-certificates \
      python3 \
      python3-pip \
      curl \
    && rm -rf /var/lib/apt/lists/*
# Free local Urdu voice (Piper ur_PK-fasih) — no API key, no quota.
RUN pip3 install --break-system-packages --no-cache-dir piper-tts \
 && mkdir -p /app/piper \
 && curl -fsSL -o /app/piper/ur_PK-fasih-medium.onnx \
      https://huggingface.co/rhasspy/piper-voices/resolve/main/ur/ur_PK/fasih/medium/ur_PK-fasih-medium.onnx \
 && curl -fsSL -o /app/piper/ur_PK-fasih-medium.onnx.json \
      https://huggingface.co/rhasspy/piper-voices/resolve/main/ur/ur_PK/fasih/medium/ur_PK-fasih-medium.onnx.json

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# Storage (SQLite DB, uploads, generated videos) persists in a volume.
VOLUME ["/app/storage"]

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
