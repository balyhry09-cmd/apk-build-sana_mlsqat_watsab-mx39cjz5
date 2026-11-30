/**
 * Pure domain rules for WhatsApp Official Sticker Pack specifications,
 * video trimming, adaptive compression budgets, contents.json manifest generation,
 * and native Android WhatsApp Intent constants.
 */

export const WHATSAPP_STICKER_SIZE = 512;
export const WHATSAPP_TRAY_ICON_SIZE = 96;
export const WHATSAPP_MAX_TRAY_BYTES = 50 * 1024; // 50 KB official WhatsApp tray icon limit
export const WHATSAPP_MAX_STATIC_BYTES = 100 * 1024; // 100 KB
export const WHATSAPP_MAX_ANIMATED_BYTES = 500 * 1024; // 500 KB
export const WHATSAPP_MIN_PACK_STICKERS = 3;
export const WHATSAPP_MAX_PACK_STICKERS = 30;

export const WHATSAPP_ENABLE_STICKER_PACK_ACTION =
  'com.whatsapp.intent.action.ENABLE_STICKER_PACK';
export const WHATSAPP_CONSUMER_PACKAGE = 'com.whatsapp';
export const WHATSAPP_BUSINESS_PACKAGE = 'com.whatsapp.w4b';
export const DEFAULT_STICKER_PROVIDER_AUTHORITY =
  'com.stickerstudiopro.app.stickercontentprovider';

export const MIN_TRIM_DURATION_SEC = 1;
export const MAX_TRIM_DURATION_SEC = 5;

export interface TrimRange {
  startTime: number;
  endTime: number;
}

export interface WhatsAppStickerEntry {
  image_file: string;
  emojis: string[];
}

export interface WhatsAppPackManifestEntry {
  identifier: string;
  name: string;
  publisher: string;
  tray_image_file: string;
  image_data_version: string;
  avoid_cache: boolean;
  animated_sticker_pack: boolean;
  publisher_email: string;
  publisher_website: string;
  privacy_policy_website: string;
  license_agreement_website: string;
  stickers: WhatsAppStickerEntry[];
}

export interface WhatsAppContentsJson {
  android_play_store_link: string;
  ios_app_store_link: string;
  sticker_packs: WhatsAppPackManifestEntry[];
}

/**
 * Clamps video trim start/end times to enforce WhatsApp's 1–5s animated sticker window.
 */
export function clampVideoTrimRange(
  start: number,
  end: number,
  videoDuration: number
): TrimRange {
  const safeDuration = Math.max(0.5, Number.isFinite(videoDuration) ? videoDuration : 5);
  const effectiveMin = Math.min(MIN_TRIM_DURATION_SEC, safeDuration);
  const effectiveMax = Math.min(MAX_TRIM_DURATION_SEC, safeDuration);

  let s = Math.max(0, Math.min(start, Math.max(0, safeDuration - effectiveMin)));
  let e = Math.max(s + effectiveMin, Math.min(end, safeDuration));

  if (e - s > effectiveMax) {
    e = s + effectiveMax;
  }
  if (e > safeDuration) {
    e = safeDuration;
    s = Math.max(0, e - effectiveMax);
  }

  return {
    startTime: Number(s.toFixed(2)),
    endTime: Number(e.toFixed(2)),
  };
}

/**
 * Computes evenly spaced timestamps to extract for an animated sticker clip.
 */
export function computeFrameTimestamps(
  startTime: number,
  endTime: number,
  fps: number,
  maxFrames = 36
): { timestamps: number[]; frameDurationMs: number } {
  const span = Math.max(0.2, endTime - startTime);
  const idealCount = Math.max(2, Math.round(span * fps));
  const count = Math.min(maxFrames, idealCount);
  const step = span / count;
  const timestamps: number[] = [];

  for (let i = 0; i < count; i++) {
    timestamps.push(Number((startTime + i * step).toFixed(4)));
  }

  const frameDurationMs = Math.max(40, Math.round((span * 1000) / count));
  return { timestamps, frameDurationMs };
}

export interface AnimatedFrameSelection {
  indices: number[];
  durationsMs: number[];
}

/**
 * Selects up to `maxFrames` frames from an animated GIF/WebP while folding
 * skipped frames' durations into the preceding kept frame so total playback speed stays identical.
 */
export function selectAnimatedFramePlan(
  rawDurationsMs: number[],
  maxFrames = 24
): AnimatedFrameSelection {
  const total = rawDurationsMs.length;
  if (total === 0) {
    return { indices: [], durationsMs: [] };
  }

  const normalized = rawDurationsMs.map((d) =>
    Number.isFinite(d) && d > 0 ? Math.max(20, Math.min(2000, Math.round(d))) : 80
  );

  if (total <= maxFrames) {
    return {
      indices: normalized.map((_, idx) => idx),
      durationsMs: normalized,
    };
  }

  const stride = Math.ceil(total / maxFrames);
  const indices: number[] = [];
  const durationsMs: number[] = [];

  for (let i = 0; i < total; i += stride) {
    let bucketMs = 0;
    const end = Math.min(total, i + stride);
    for (let j = i; j < end; j++) {
      bucketMs += normalized[j];
    }
    indices.push(i);
    durationsMs.push(Math.max(30, Math.min(2000, bucketMs)));
  }

  return { indices, durationsMs };
}

/**
 * Validates whether a sticker meets WhatsApp's official size & dimension limits.
 */
export function checkWhatsAppCompliance(params: {
  width: number;
  height: number;
  sizeBytes: number;
  isAnimated: boolean;
}): {
  isCompliant: boolean;
  maxBytes: number;
  usagePercent: number;
  reason?: string;
} {
  const maxBytes = params.isAnimated
    ? WHATSAPP_MAX_ANIMATED_BYTES
    : WHATSAPP_MAX_STATIC_BYTES;

  const usagePercent = Math.min(100, Math.round((params.sizeBytes / maxBytes) * 100));

  if (params.width !== WHATSAPP_STICKER_SIZE || params.height !== WHATSAPP_STICKER_SIZE) {
    return {
      isCompliant: false,
      maxBytes,
      usagePercent,
      reason: `المقاس يجب أن يكون ${WHATSAPP_STICKER_SIZE}×${WHATSAPP_STICKER_SIZE}`,
    };
  }

  if (params.sizeBytes > maxBytes) {
    return {
      isCompliant: false,
      maxBytes,
      usagePercent: 100,
      reason: `الحجم يتجاوز الحد الأقصى (${Math.round(maxBytes / 1024)} KB)`,
    };
  }

  return {
    isCompliant: true,
    maxBytes,
    usagePercent,
  };
}

/**
 * Validates whether a 96x96 tray icon complies with WhatsApp's <= 50KB rule.
 */
export function checkTrayIconCompliance(sizeBytes: number): boolean {
  return sizeBytes > 0 && sizeBytes <= WHATSAPP_MAX_TRAY_BYTES;
}

/**
 * Formats byte counts cleanly in KB with 1 decimal place.
 */
export function formatFileSizeKB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 KB';
  const kb = bytes / 1024;
  return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
}

/**
 * Sanitizes pack names for safe Android Documents / .wastickers filenames.
 */
export function sanitizeExportFilename(name: string, fallback = 'sticker-pack'): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * WhatsApp Sticker Pack identifiers MUST contain only ASCII alphanumeric, `_`, `-`, or `.`
 * and be 1–128 chars long.
 */
export function sanitizePackIdentifier(rawId: string): string {
  const cleaned = rawId
    .trim()
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'sticker_studio_pack_1';
}

/**
 * Builds the official WhatsApp StickerContentProvider `contents.json` manifest.
 */
export function buildWhatsAppContentsJson(params: {
  packId: string;
  name: string;
  author: string;
  stickers: Array<{ filename: string; isAnimated: boolean; emojis?: string[] }>;
  imageDataVersion?: string;
}): WhatsAppContentsJson {
  const identifier = sanitizePackIdentifier(params.packId);
  const animatedPack = params.stickers.some((s) => s.isAnimated);

  return {
    android_play_store_link: '',
    ios_app_store_link: '',
    sticker_packs: [
      {
        identifier,
        name: params.name.trim() || 'Sticker Studio Pack',
        publisher: params.author.trim() || 'Sticker Studio Pro',
        tray_image_file: 'tray.png',
        image_data_version: params.imageDataVersion ?? '1',
        avoid_cache: false,
        animated_sticker_pack: animatedPack,
        publisher_email: '',
        publisher_website: '',
        privacy_policy_website: '',
        license_agreement_website: '',
        stickers: params.stickers.slice(0, WHATSAPP_MAX_PACK_STICKERS).map((s) => ({
          image_file: s.filename,
          emojis: s.emojis && s.emojis.length > 0 ? s.emojis.slice(0, 3) : ['😂', '🔥'],
        })),
      },
    ],
  };
}

/**
 * Computes quality candidates for adaptive WebP compression loop.
 */
export function getCompressionQualitySteps(isAnimated: boolean): number[] {
  return isAnimated
    ? [0.78, 0.65, 0.52, 0.4, 0.3, 0.22]
    : [0.92, 0.84, 0.75, 0.64, 0.52, 0.4, 0.28];
}
