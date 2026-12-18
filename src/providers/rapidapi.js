'use strict';

// RapidAPI RunwayML provider (fortunehoppers listing on RapidAPI).
// Docs: https://rapidapi.com/fortunehoppers/api/runwayml
// Host: runwayml.p.rapidapi.com
// Auth: RAPIDAPI_KEY environment variable (X-RapidAPI-Key header).
// Optional: RAPIDAPI_HOST, RAPIDAPI_MODEL (default 'gen3'),
//           RAPIDAPI_CALLBACK_URL.
//
// Endpoints used:
//   POST /generate/text             { text_prompt, model, width, height, motion, seed, callback_url, time } -> { uuid }
//   POST /generate/imageDescription { text_prompt, img_prompt, model, image_as_end_frame, flip, motion, seed, callback_url, time } -> { uuid }
//   GET  /status?uuid=...           -> { status, url, ... }

const { BaseProvider, httpJson, pollUntil, downloadTo } = require('./base');

const HOST = process.env.RAPIDAPI_HOST || 'runwayml.p.rapidapi.com';
const BASE = `https://${HOST}`;

function headers() {
  return {
    'Content-Type': 'application/json',
    'x-rapidapi-key': process.env.RAPIDAPI_KEY,
    'x-rapidapi-host': HOST,
  };
}

// Map app aspect ratios to the width/height pairs this API expects.
function dimensions(aspectRatio) {
  switch (aspectRatio) {
    case '9:16': return { width: 768, height: 1344 };
    case '1:1': return { width: 1024, height: 1024 };
    case '4:3': return { width: 1152, height: 864 };
    case '3:4': return { width: 864, height: 1152 };
    case '21:9': return { width: 1584, height: 672 };
    case '16:9':
    default: return { width: 1344, height: 768 };
  }
}

class RapidApiProvider extends BaseProvider {
  constructor() {
    super('rapidapi-runway', 'Runway via RapidAPI');
  }

  isConfigured() {
    return Boolean(process.env.RAPIDAPI_KEY);
  }

  async generateVideo({ prompt, imagePath, imageUrl, durationSeconds = 5, aspectRatio = '16:9', seed }) {
    if (!this.isConfigured()) {
      throw new Error('RAPIDAPI_KEY is not set');
    }

    const model = process.env.RAPIDAPI_MODEL || 'gen3';
    const time = Number(durationSeconds) >= 10 ? 10 : 5;
    const common = {
      text_prompt: prompt,
      model,
      motion: 5,
      seed: Number.isFinite(seed) ? seed : 0,
      callback_url: process.env.RAPIDAPI_CALLBACK_URL || '',
      time,
    };

    let path;
    let body;
    if (imageUrl) {
      // Image-to-video: this API needs a publicly reachable image URL.
      path = '/generate/imageDescription';
      body = {
        ...common,
        img_prompt: imageUrl,
        image_as_end_frame: false,
        flip: false,
      };
    } else {
      // Text-to-video. A local imagePath cannot be sent to RapidAPI,
      // so reference images are only used when imageUrl is provided.
      path = '/generate/text';
      body = { ...common, ...dimensions(aspectRatio) };
    }

    const created = await httpJson(`${BASE}${path}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
    });

    const uuid = created && (created.uuid || created.id || created.task_id);
    if (!uuid) {
      throw new Error(`RapidAPI RunwayML did not return a task uuid: ${JSON.stringify(created)}`);
    }

    const done = await pollUntil(async () => {
      const status = await httpJson(`${BASE}/status?uuid=${encodeURIComponent(uuid)}`, {
        headers: headers(),
      });
      const state = String((status && status.status) || '').toLowerCase();
      if (['success', 'succeeded', 'completed', 'complete', 'done'].includes(state)) {
        return status;
      }
      if (['failed', 'failure', 'error', 'cancelled', 'canceled'].includes(state)) {
        throw new Error(`RapidAPI RunwayML task ${uuid} failed: ${JSON.stringify(status)}`);
      }
      return null; // still pending / processing
    }, { intervalMs: 10000, timeoutMs: 15 * 60 * 1000 });

    const videoUrl = done && (done.url || done.video_url || (Array.isArray(done.output) ? done.output[0] : null));
    if (!videoUrl) {
      throw new Error(`RapidAPI RunwayML task ${uuid} finished without a video URL: ${JSON.stringify(done)}`);
    }

    const localPath = await downloadTo(videoUrl, 'mp4');
    return { localPath, remoteUrl: videoUrl, providerTaskId: uuid, model };
  }
}

module.exports = { RapidApiProvider };
