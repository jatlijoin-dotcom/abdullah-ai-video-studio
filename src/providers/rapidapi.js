'use strict';
/**
 * providers/rapidapi.js — RunwayML via RapidAPI adapter.
 *
 * Listing: https://rapidapi.com/fortunehoppers/api/runwayml
 * Host: runwayml.p.rapidapi.com (override with RAPIDAPI_HOST)
 * Auth: RAPIDAPI_KEY env var, sent as the x-rapidapi-key header.
 * Optional: RAPIDAPI_MODEL (default 'gen3'), RAPIDAPI_CALLBACK_URL,
 *           RAPIDAPI_IMAGE_URL (public reference-image URL).
 *
 * Endpoints (verified in the RapidAPI playground):
 *   POST /generate/text
 *     { text_prompt, model, width, height, motion, seed, callback_url, time }
 *     -> { status, uuid }
 *   POST /generate/imageDescription
 *     { text_prompt, img_prompt, model, image_as_end_frame, flip, motion,
 *       seed, callback_url, time } -> { status, uuid }
 *     img_prompt must be a PUBLIC image URL; a local referenceImagePath
 *     cannot be sent, so image-to-video only runs when a public URL is
 *     available via RAPIDAPI_IMAGE_URL (otherwise text-to-video is used).
 *   GET /status?uuid=... -> { status: 'success', url, ... }
 *
 * Clips are 5s or 10s (time). No generated audio — the pipeline adds
 * voice-over + music in FFmpeg, same as the native Runway provider.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const axios = require('axios');
const { VideoProvider, ProviderError, sleep, downloadToFile } = require('./base');

const HOST = process.env.RAPIDAPI_HOST || 'runwayml.p.rapidapi.com';
const POLL_INTERVAL_MS = 10000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000;

function dimensions(aspect) {
  switch (aspect) {
    case '9:16': return { width: 768, height: 1344 };
    case '1:1': return { width: 1024, height: 1024 };
    case '4:3': return { width: 1152, height: 864 };
    case '3:4': return { width: 864, height: 1152 };
    case '21:9': return { width: 1584, height: 672 };
    case '16:9':
    default: return { width: 1344, height: 768 };
  }
}

class RapidApiProvider extends VideoProvider {
  get name() {
    return 'rapidapi-runway';
  }

  get capabilities() {
    return {
      supportsReferenceImage: true,
      maxClipSeconds: 10,
      supportsAudio: false,
      native4K: false,
    };
  }

  estimateCostSeconds(seconds) {
    return {
      amount: null,
      currency: 'USD',
      note: 'RapidAPI subscription based (Basic free plan: 5 video generations/month); no verified per-second USD rate. See https://rapidapi.com/fortunehoppers/api/runwayml/pricing',
    };
  }

  _client(apiKey) {
    return axios.create({
      baseURL: `https://${HOST}`,
      headers: {
        'Content-Type': 'application/json',
        'x-rapidapi-key': apiKey,
        'x-rapidapi-host': HOST,
      },
      timeout: 60000,
    });
  }

  async generateClip({ scenePrompt, referenceImagePath, aspect = '9:16', durationSec = 8, outDir }) {
    const apiKey = this.requireKey('RAPIDAPI_KEY');
    const client = this._client(apiKey);
    const time = durationSec >= 8 ? 10 : 5;
    const common = {
      text_prompt: scenePrompt,
      model: process.env.RAPIDAPI_MODEL || 'gen3',
      motion: 5,
      seed: 0,
      callback_url: process.env.RAPIDAPI_CALLBACK_URL || '',
      time,
    };

    const imageUrl = process.env.RAPIDAPI_IMAGE_URL || '';
    let created;
    try {
      if (imageUrl) {
        const res = await client.post('/generate/imageDescription', {
          ...common,
          img_prompt: imageUrl,
          image_as_end_frame: false,
          flip: false,
        });
        created = res.data;
      } else {
        if (referenceImagePath) {
          console.warn('[rapidapi-runway] referenceImagePath is local and cannot be sent to RapidAPI; using text-to-video. Set RAPIDAPI_IMAGE_URL to a public image URL for image-to-video.');
        }
        const res = await client.post('/generate/text', {
          ...common,
          ...dimensions(aspect),
        });
        created = res.data;
      }
    } catch (err) {
      throw new ProviderError('PROVIDER_ERROR', `RapidAPI RunwayML request failed: ${providerErrorMessage(err)}`);
    }

    const uuid = created && (created.uuid || created.id || created.task_id);
    if (!uuid) {
      throw new ProviderError('PROVIDER_ERROR', `RapidAPI RunwayML did not return a task uuid: ${JSON.stringify(created).slice(0, 300)}`);
    }

    const clipPath = await this._pollAndDownload(uuid, client, outDir);
    return { clipPath, providerJobId: uuid, durationSec: time, status: 'complete' };
  }

  async checkStatus(taskId) {
    const apiKey = this.requireKey('RAPIDAPI_KEY');
    const task = await this._getStatus(taskId, this._client(apiKey));
    const state = String((task && task.status) || '').toLowerCase();
    if (['success', 'succeeded', 'completed', 'complete', 'done'].includes(state)) {
      return { status: 'complete', output: task.url ? [task.url] : [] };
    }
    if (['failed', 'failure', 'error', 'cancelled', 'canceled'].includes(state)) {
      return { status: 'failed', error: task.error || task.message || 'unknown' };
    }
    return { status: 'processing' };
  }

  async _getStatus(uuid, client) {
    try {
      const res = await client.get('/status', { params: { uuid } });
      return res.data;
    } catch (err) {
      throw new ProviderError('PROVIDER_ERROR', `RapidAPI RunwayML status check failed: ${providerErrorMessage(err)}`);
    }
  }

  async _pollAndDownload(uuid, client, outDir) {
    const started = Date.now();
    for (;;) {
      const task = await this._getStatus(uuid, client);
      const state = String((task && task.status) || '').toLowerCase();
      if (['success', 'succeeded', 'completed', 'complete', 'done'].includes(state)) {
        const url = task.url || task.video_url || (Array.isArray(task.output) ? task.output[0] : null);
        if (!url) {
          throw new ProviderError('PROVIDER_ERROR', 'RapidAPI RunwayML task succeeded but returned no video URL.');
        }
        await fs.promises.mkdir(outDir, { recursive: true });
        const dest = path.join(outDir, `rapidapi-runway-${randomUUID()}.mp4`);
        await downloadToFile(url, dest);
        return dest;
      }
      if (['failed', 'failure', 'error', 'cancelled', 'canceled'].includes(state)) {
        throw new ProviderError('PROVIDER_ERROR', `RapidAPI RunwayML generation failed: ${JSON.stringify(task).slice(0, 300)}`);
      }
      if (Date.now() - started > POLL_TIMEOUT_MS) {
        throw new ProviderError('PROVIDER_TIMEOUT', `RapidAPI RunwayML generation timed out after ${POLL_TIMEOUT_MS / 60000} minutes (task ${uuid}).`);
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }
}

function providerErrorMessage(err) {
  if (err.response && err.response.data) {
    return `HTTP ${err.response.status}: ${JSON.stringify(err.response.data).slice(0, 300)}`;
  }
  return err.message || String(err);
}

module.exports = { RapidApiProvider };
