import JSZip from 'jszip';
import { AppSettings, StickerItem, StickerPack, WhatsAppTargetApp } from '../types/sticker';
import {
  buildWhatsAppContentsJson,
  DEFAULT_STICKER_PROVIDER_AUTHORITY,
  sanitizeExportFilename,
  sanitizePackIdentifier,
  WHATSAPP_ENABLE_STICKER_PACK_ACTION,
} from '../utils/stickerRules';
import { generateTrayIcon96 } from './stickerProcessor';

export interface ExportOutcome {
  method: 'whatsapp-native-intent' | 'capacitor-wastickers-share' | 'web-share' | 'direct-download';
  message: string;
  filename: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result ?? '');
      const commaIndex = dataUrl.indexOf(',');
      resolve(commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl);
    };
    reader.onerror = () => reject(reader.error ?? new Error('فشل قراءة الملف'));
    reader.readAsDataURL(blob);
  });
}

function triggerDirectDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Prepares the strict official WhatsApp Sticker Pack payload:
 * - contents.json (WhatsApp StickerContentProvider schema)
 * - tray.png (96x96 transparent PNG <= 50KB)
 * - 01.webp .. N.webp (512x512 transparent WebP, static <= 100KB / animated <= 500KB)
 */
export async function prepareWhatsAppPackBundle(
  pack: StickerPack,
  stickers: StickerItem[]
): Promise<{
  identifier: string;
  contentsJsonString: string;
  trayBlob: Blob;
  numberedStickers: Array<{ filename: string; blob: Blob; isAnimated: boolean }>;
}> {
  if (stickers.length === 0) {
    throw new Error('الحزمة فارغة — أضف ملصقاً واحداً على الأقل قبل الإضافة إلى واتساب');
  }

  const limited = stickers.slice(0, 30);
  const trayBlob = pack.trayIconBlob ?? (await generateTrayIcon96(limited[0].blob));
  const numberedStickers = limited.map((s, idx) => ({
    filename: `${String(idx + 1).padStart(2, '0')}.webp`,
    blob: s.blob,
    isAnimated: s.isAnimated,
  }));

  const identifier = sanitizePackIdentifier(pack.id);
  const manifest = buildWhatsAppContentsJson({
    packId: identifier,
    name: pack.name,
    author: pack.author,
    stickers: numberedStickers.map((s) => ({
      filename: s.filename,
      isAnimated: s.isAnimated,
    })),
    imageDataVersion: String(Math.max(1, Math.floor(Date.now() / 1000) % 100000)),
  });

  return {
    identifier,
    contentsJsonString: JSON.stringify(manifest, null, 2),
    trayBlob,
    numberedStickers,
  };
}

/**
 * Builds an official `.wastickers` ZIP archive containing `contents.json`, `title.txt`,
 * `author.txt`, `tray.png` (96x96 < 50KB), and numbered 512x512 `.webp` stickers.
 */
export async function buildWaStickersPackArchive(
  pack: StickerPack,
  stickers: StickerItem[]
): Promise<{ blob: Blob; filename: string; contentsJsonString: string }> {
  const bundle = await prepareWhatsAppPackBundle(pack, stickers);

  const zip = new JSZip();
  zip.file('contents.json', bundle.contentsJsonString);
  zip.file('title.txt', pack.name.trim() || 'حزمة ملصقات');
  zip.file('author.txt', pack.author.trim() || 'Sticker Studio Pro');
  zip.file('tray.png', bundle.trayBlob);

  for (const st of bundle.numberedStickers) {
    zip.file(st.filename, st.blob);
  }

  const archiveBlob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/octet-stream',
    compression: 'STORE',
  });

  const safeName = sanitizeExportFilename(pack.name, 'whatsapp-pack');
  return {
    blob: archiveBlob,
    filename: `${safeName}.wastickers`,
    contentsJsonString: bundle.contentsJsonString,
  };
}

/**
 * Writes the WhatsApp pack folder (`sticker_packs/<identifier>/...` + `contents.json`) to
 * Capacitor Android storage and fires the native WhatsApp `ENABLE_STICKER_PACK` Intent
 * via `StickerContentProvider` for WhatsApp (`com.whatsapp`) and WhatsApp Business (`com.whatsapp.w4b`).
 */
async function tryAddPackViaNativeWhatsAppApi(
  pack: StickerPack,
  stickers: StickerItem[],
  settings?: Pick<AppSettings, 'whatsappTarget' | 'stickerProviderAuthority'>
): Promise<ExportOutcome | null> {
  const filesystem = window.Capacitor?.Plugins?.Filesystem;
  const nativeWhatsAppPlugin = window.Capacitor?.Plugins?.WhatsAppStickers;
  const jsBridge = window.WhatsAppStickerBridge;

  if (!filesystem || (!nativeWhatsAppPlugin && !jsBridge)) {
    return null;
  }

  const bundle = await prepareWhatsAppPackBundle(pack, stickers);
  const authority =
    settings?.stickerProviderAuthority?.trim() || DEFAULT_STICKER_PROVIDER_AUTHORITY;
  const targetPackage: WhatsAppTargetApp = settings?.whatsappTarget ?? 'both';
  const packDir = `sticker_packs/${bundle.identifier}`;

  // 1. Write official contents.json (both pack-level and root index for StickerContentProvider)
  await filesystem.writeFile({
    path: `${packDir}/contents.json`,
    data: bundle.contentsJsonString,
    directory: 'DATA',
    encoding: 'utf8',
    recursive: true,
  });
  await filesystem.writeFile({
    path: 'sticker_packs/contents.json',
    data: bundle.contentsJsonString,
    directory: 'DATA',
    encoding: 'utf8',
    recursive: true,
  });

  // 2. Write 96x96 tray.png (< 50KB)
  await filesystem.writeFile({
    path: `${packDir}/tray.png`,
    data: await blobToBase64(bundle.trayBlob),
    directory: 'DATA',
    recursive: true,
  });

  // 3. Write all 512x512 transparent .webp stickers
  for (const st of bundle.numberedStickers) {
    await filesystem.writeFile({
      path: `${packDir}/${st.filename}`,
      data: await blobToBase64(st.blob),
      directory: 'DATA',
      recursive: true,
    });
  }

  // 4. Launch native Android WhatsApp Intent: com.whatsapp.intent.action.ENABLE_STICKER_PACK
  if (nativeWhatsAppPlugin) {
    await nativeWhatsAppPlugin.addStickerPack({
      identifier: bundle.identifier,
      name: pack.name,
      authority,
      intentAction: WHATSAPP_ENABLE_STICKER_PACK_ACTION,
      targetPackage,
    });
  } else if (jsBridge) {
    jsBridge.addStickerPack(bundle.identifier, pack.name, authority, targetPackage);
  }

  return {
    method: 'whatsapp-native-intent',
    filename: `${bundle.identifier}/contents.json`,
    message: `تم فتح شاشة الإضافة الأصلية داخل واتساب لحزمة "${pack.name}"`,
  };
}

/**
 * Fallback Capacitor Filesystem + Share for `.wastickers` or single `.webp` files when
 * the native WhatsAppStickers plugin isn't installed in the Android shell yet.
 */
async function shareViaCapacitorShare(params: {
  blob: Blob;
  filename: string;
  title: string;
  text: string;
  dialogTitle: string;
}): Promise<ExportOutcome | null> {
  const filesystem = window.Capacitor?.Plugins?.Filesystem;
  const sharePlugin = window.Capacitor?.Plugins?.Share;

  if (!filesystem || !sharePlugin) {
    return null;
  }

  const base64Data = await blobToBase64(params.blob);
  const targetPath = `StickerStudioPro/${params.filename}`;

  const writeRes = await filesystem.writeFile({
    path: targetPath,
    data: base64Data,
    directory: 'DOCUMENTS',
    recursive: true,
  });

  await sharePlugin.share({
    title: params.title,
    text: params.text,
    url: writeRes.uri,
    files: [writeRes.uri],
    dialogTitle: params.dialogTitle,
  });

  return {
    method: 'capacitor-wastickers-share',
    filename: params.filename,
    message: `تم تجهيز "${params.filename}" وفتح نافذة المشاركة الأصلية لاستيراده في واتساب`,
  };
}

/**
 * Primary entry point for "إضافة الحزمة إلى واتساب مباشرة":
 * 1) On Android APK with Capacitor WhatsAppStickers / StickerContentProvider: writes
 *    `contents.json` + `tray.png` (96x96 <50KB) + `*.webp` (512x512) and invokes
 *    `Intent("com.whatsapp.intent.action.ENABLE_STICKER_PACK")` directly for WhatsApp & WhatsApp Business.
 * 2) In browser / Capacitor without native plugin: exports `.wastickers` (containing `contents.json`,
 *    `tray.png`, and `.webp` stickers) via `Share.share` / Web Share / direct download.
 */
export async function exportPackToWhatsApp(
  pack: StickerPack,
  stickers: StickerItem[],
  settings?: Pick<AppSettings, 'whatsappTarget' | 'stickerProviderAuthority'>
): Promise<ExportOutcome> {
  // 1. Native Android WhatsApp Sticker Pack API (ENABLE_STICKER_PACK Intent)
  try {
    const nativeIntentRes = await tryAddPackViaNativeWhatsAppApi(pack, stickers, settings);
    if (nativeIntentRes) return nativeIntentRes;
  } catch {
    // Fall through gracefully to .wastickers archive sharing
  }

  // 2. Build full .wastickers bundle (includes official contents.json + tray.png + 512x512 webp)
  const { blob, filename } = await buildWaStickersPackArchive(pack, stickers);

  // 3. Capacitor Share fallback
  try {
    const capRes = await shareViaCapacitorShare({
      blob,
      filename,
      title: pack.name,
      text: `حزمة ملصقات واتساب: ${pack.name} (${stickers.length} ملصقات)`,
      dialogTitle: 'إضافة الحزمة إلى واتساب (.wastickers)',
    });
    if (capRes) return capRes;
  } catch {
    // Fall through
  }

  // 4. Web Share API (mobile browsers)
  try {
    const file = new File([blob], filename, { type: 'application/octet-stream' });
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({
        title: pack.name,
        text: `حزمة ملصقات واتساب — ${pack.name}`,
        files: [file],
      });
      return {
        method: 'web-share',
        filename,
        message: `تمت مشاركة ملف "${filename}" لاستيراد الحزمة في واتساب`,
      };
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        method: 'web-share',
        filename,
        message: 'تم إلغاء المشاركة',
      };
    }
  }

  // 5. Direct `.wastickers` file download (desktop & unsupported browsers)
  triggerDirectDownload(blob, filename);
  return {
    method: 'direct-download',
    filename,
    message: `تم تجهيز وتنزيل حزمة "${filename}" شاملة contents.json وأيقونة 96×96 وملصقات 512×512`,
  };
}

/**
 * Shares or downloads a single 512x512 WebP sticker.
 */
export async function shareSingleSticker(sticker: StickerItem): Promise<ExportOutcome> {
  const safeName = sanitizeExportFilename(sticker.name, 'sticker');
  const filename = `${safeName}.webp`;

  try {
    const capRes = await shareViaCapacitorShare({
      blob: sticker.blob,
      filename,
      title: sticker.name,
      text: 'ملصق واتساب من Sticker Studio Pro',
      dialogTitle: 'مشاركة الملصق',
    });
    if (capRes) return capRes;
  } catch {
    // Fall through
  }

  try {
    const file = new File([sticker.blob], filename, { type: 'image/webp' });
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({
        title: sticker.name,
        files: [file],
      });
      return {
        method: 'web-share',
        filename,
        message: 'تمت مشاركة الملصق بنجاح',
      };
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        method: 'web-share',
        filename,
        message: 'تم إلغاء المشاركة',
      };
    }
  }

  triggerDirectDownload(sticker.blob, filename);
  return {
    method: 'direct-download',
    filename,
    message: `تم تنزيل الملصق "${filename}" (512×512 WebP)`,
  };
}

export function downloadSingleStickerFile(sticker: StickerItem): void {
  const safeName = sanitizeExportFilename(sticker.name, 'sticker');
  triggerDirectDownload(sticker.blob, `${safeName}.webp`);
}

export function isNativeWhatsAppStickerApiAvailable(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor?.Plugins?.Filesystem &&
      (window.Capacitor?.Plugins?.WhatsAppStickers || window.WhatsAppStickerBridge)
  );
}

export function isCapacitorNativeAvailable(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor?.Plugins?.Filesystem &&
      window.Capacitor?.Plugins?.Share
  );
}
