const express = require('express');
const sharp = require('sharp');
const axios = require('axios');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;
const MAX_DIMENSION = 1200;
const WEBP_QUALITY = 82;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// SSE client registry
const sseClients = new Set();

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  emit(res, { type: 'connected' });

  req.on('close', () => sseClients.delete(res));
});

function emit(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(data) {
  for (const client of sseClients) {
    emit(client, data);
  }
}

function sanitizeLabel(label) {
  return (
    label
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9-_]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'set'
  );
}

async function downloadImage(url) {
  const response = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 30000,
    maxContentLength: 50 * 1024 * 1024,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BangaTools/1.0)' },
  });
  return Buffer.from(response.data);
}

async function processImage(buffer, outputPath) {
  const image = sharp(buffer);
  const meta = await image.metadata();

  let pipeline = image;
  if ((meta.width || 0) > MAX_DIMENSION || (meta.height || 0) > MAX_DIMENSION) {
    pipeline = pipeline.resize(MAX_DIMENSION, MAX_DIMENSION, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  const info = await pipeline
    .webp({ quality: WEBP_QUALITY, effort: 4 })
    .toFile(outputPath);

  return {
    original: { width: meta.width, height: meta.height },
    output: { width: info.width, height: info.height, size: info.size },
  };
}

app.post('/api/process', async (req, res) => {
  const { sets, outputDir } = req.body;

  if (!Array.isArray(sets) || sets.length === 0) {
    return res.status(400).json({ error: 'No sets provided' });
  }

  const baseDir = path.resolve(outputDir || './output');
  res.json({ status: 'started', outputDir: baseDir });

  setImmediate(async () => {
    const totalImages = sets.reduce((n, s) => n + (s.urls || []).length, 0);
    broadcast({ type: 'start', totalSets: sets.length, totalImages });

    for (let si = 0; si < sets.length; si++) {
      const { label, urls } = sets[si];
      const safeLabel = sanitizeLabel(label);
      const setDir = path.join(baseDir, safeLabel);

      try {
        fs.mkdirSync(setDir, { recursive: true });
      } catch (err) {
        broadcast({ type: 'set_error', label, message: `Cannot create directory: ${err.message}` });
        continue;
      }

      broadcast({ type: 'set_start', label, safeLabel, total: urls.length, setIndex: si + 1 });

      for (let i = 0; i < urls.length; i++) {
        const url = urls[i].trim();
        const seq = i + 1;
        const filename = `${safeLabel}-${seq}.webp`;
        const outputPath = path.join(setDir, filename);

        if (!url) {
          broadcast({ type: 'image_skip', label, seq });
          continue;
        }

        broadcast({ type: 'image_start', label, url, seq, filename, status: 'downloading' });

        try {
          const buffer = await downloadImage(url);
          broadcast({ type: 'image_progress', label, url, seq, filename, status: 'processing' });

          const result = await processImage(buffer, outputPath);
          broadcast({ type: 'image_done', label, url, seq, filename, outputPath, result });
        } catch (err) {
          broadcast({ type: 'image_error', label, url, seq, message: err.message });
        }
      }

      broadcast({ type: 'set_done', label, safeLabel, setDir });
    }

    broadcast({ type: 'complete' });
  });
});

app.listen(PORT, () => {
  console.log(`BangaTools running at http://localhost:${PORT}`);
});
