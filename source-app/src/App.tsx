import { useCallback, useEffect, useRef, useState } from 'react';
import { BottomNav } from './components/BottomNav';
import { GifLibraryTab } from './components/GifLibraryTab';
import { Header } from './components/Header';
import { PacksTab } from './components/PacksTab';
import { SettingsModal } from './components/SettingsModal';
import { StudioTab } from './components/StudioTab';
import { STUDIO_SAMPLE_TEMPLATES } from './data/samples';
import { removeBackgroundAI } from './services/aiSegmentation';
import { readClipboardTextSafely } from './services/gifService';
import {
  exportStaticWhatsAppWebP,
  fitMediaToSquareCanvas,
  generateTrayIcon96,
  loadImageElement,
  renderStickerComposition,
} from './services/stickerProcessor';
import {
  deletePackAndStickers,
  deleteStickerById,
  getAllPacks,
  getAllStickers,
  loadSettings,
  putPack,
  putSticker,
  saveSettings,
} from './services/storage';
import {
  AppSettings,
  StickerItem,
  StickerPack,
  StudioImportedMedia,
  TabId,
} from './types/sticker';
import { parseGiphyOrMediaUrl } from './utils/giphyUrlParser';
import { WHATSAPP_STICKER_SIZE } from './utils/stickerRules';

interface ToastState {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [activeTab, setActiveTab] = useState<TabId>('studio');
  const [packs, setPacks] = useState<StickerPack[]>([
    {
      id: 'pack-default-arabic',
      name: 'رياكشنات عربية يومية',
      author: 'Sticker Studio Pro',
      createdAt: 0,
    },
  ]);
  const [stickers, setStickers] = useState<StickerItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [activeEditorMedia, setActiveEditorMedia] = useState<StudioImportedMedia | null>(null);
  const [caughtClipboardUrl, setCaughtClipboardUrl] = useState<{
    url: string;
    ts: number;
  } | null>(null);
  const lastHandledClipboardUrlRef = useRef<string>('');

  const handleConsumeEditorMedia = useCallback(() => {
    setActiveEditorMedia(null);
  }, []);

  const notify = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
      const id = Date.now();
      setToast({ id, message, tone });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveSettings(settings);
  }, [settings]);

  // Auto-Catch on App Resume (visibilitychange, window focus, Capacitor App appStateChange)
  const checkClipboardForGiphyOnResume = useCallback(async () => {
    const text = await readClipboardTextSafely();
    if (!text) return;
    const parsed = parseGiphyOrMediaUrl(text);
    if (!parsed) return;
    if (parsed.originalUrl === lastHandledClipboardUrlRef.current) return;

    lastHandledClipboardUrlRef.current = parsed.originalUrl;
    setCaughtClipboardUrl({ url: parsed.originalUrl, ts: Date.now() });
    setActiveTab('gif');
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkClipboardForGiphyOnResume();
      }
    };
    const onWindowFocus = () => {
      void checkClipboardForGiphyOnResume();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);

    let removeCapListener: (() => void) | null = null;
    const capApp = window.Capacitor?.Plugins?.App;
    if (capApp && typeof capApp.addListener === 'function') {
      const handlePromise = capApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void checkClipboardForGiphyOnResume();
        }
      });
      Promise.resolve(handlePromise)
        .then((handle) => {
          if (handle && typeof handle.remove === 'function') {
            removeCapListener = () => {
              void handle.remove();
            };
          }
        })
        .catch(() => undefined);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
      removeCapListener?.();
    };
  }, [checkClipboardForGiphyOnResume]);

  // Hydrate packs & stickers from IndexedDB (and seed starter pack on very first run)
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      try {
        const storedPacks = await getAllPacks();
        const storedStickers = await getAllStickers();

        if (storedPacks.length > 0) {
          if (!cancelled) {
            setPacks(storedPacks);
            setStickers(storedStickers);
            if (!storedPacks.some((p) => p.id === settings.activePackId)) {
              setSettings((prev) => ({ ...prev, activePackId: storedPacks[0].id }));
            }
            setHydrated(true);
          }
          return;
        }

        // First-run deterministic seed pack so user immediately has a rich WhatsApp pack to explore
        const defaultPackId = 'pack-default-arabic';
        const seededStickers: StickerItem[] = [];

        for (let i = 0; i < 2; i++) {
          const tpl = STUDIO_SAMPLE_TEMPLATES[i];
          try {
            const img = await loadImageElement(tpl.src);
            const base = fitMediaToSquareCanvas(img, WHATSAPP_STICKER_SIZE, 28);
            const seg = await removeBackgroundAI(base, 2);
            const outCanvas = document.createElement('canvas');
            outCanvas.width = WHATSAPP_STICKER_SIZE;
            outCanvas.height = WHATSAPP_STICKER_SIZE;
            const ctx = outCanvas.getContext('2d');
            if (ctx) {
              renderStickerComposition(ctx, {
                baseCanvas: base,
                maskCanvas: seg.maskCanvas,
                outline: { enabled: true, width: 10, color: '#ffffff' },
                textLayers: [
                  {
                    id: `seed-txt-${i}`,
                    text: tpl.defaultCaption,
                    fontFamily: 'Cairo',
                    fontSize: 52,
                    color: '#ffffff',
                    strokeColor: '#0f172a',
                    strokeWidth: 4,
                    shadow: true,
                    x: 256,
                    y: 446,
                  },
                ],
                emojiLayers: [],
              });
            }
            const blob = await exportStaticWhatsAppWebP(outCanvas);
            const item: StickerItem = {
              id: `seed-sticker-${i + 1}`,
              packId: defaultPackId,
              name: tpl.title,
              isAnimated: false,
              width: WHATSAPP_STICKER_SIZE,
              height: WHATSAPP_STICKER_SIZE,
              sizeBytes: blob.size,
              createdAt: Date.now() - (2 - i) * 1000,
              blob,
              sourceType: 'studio-image',
            };
            await putSticker(item);
            seededStickers.push(item);
          } catch {
            // Skip individual seed failure gracefully
          }
        }

        const trayIconBlob =
          seededStickers[0] ? await generateTrayIcon96(seededStickers[0].blob) : null;

        const defaultPack: StickerPack = {
          id: defaultPackId,
          name: 'رياكشنات عربية يومية',
          author: 'Sticker Studio Pro',
          createdAt: Date.now(),
          trayIconBlob,
        };

        await putPack(defaultPack);

        if (!cancelled) {
          setPacks([defaultPack]);
          setStickers(seededStickers);
          setSettings((prev) => ({ ...prev, activePackId: defaultPack.id }));
          setHydrated(true);
        }
      } catch {
        // Fallback in-memory pack if IndexedDB unavailable
        const fallbackPack: StickerPack = {
          id: 'pack-default-arabic',
          name: 'رياكشنات عربية يومية',
          author: 'Sticker Studio Pro',
          createdAt: Date.now(),
        };
        if (!cancelled) {
          setPacks([fallbackPack]);
          setHydrated(true);
        }
      }
    };

    hydrate();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleTheme = () => {
    setSettings((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }));
  };

  const handleChangeActivePack = (packId: string) => {
    setSettings((prev) => ({ ...prev, activePackId: packId }));
  };

  const handleSaveSticker = async (params: {
    blob: Blob;
    name: string;
    isAnimated: boolean;
    packId: string;
    sourceType: 'studio-image' | 'studio-video' | 'gif';
  }) => {
    const newSticker: StickerItem = {
      id: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      packId: params.packId,
      name: params.name,
      isAnimated: params.isAnimated,
      width: WHATSAPP_STICKER_SIZE,
      height: WHATSAPP_STICKER_SIZE,
      sizeBytes: params.blob.size,
      createdAt: Date.now(),
      blob: params.blob,
      sourceType: params.sourceType,
    };

    await putSticker(newSticker);
    setStickers((prev) => [newSticker, ...prev]);

    // If the target pack doesn't have a tray icon yet, auto-generate its 96x96 tray icon
    const targetPack = packs.find((p) => p.id === params.packId);
    if (targetPack && !targetPack.trayIconBlob) {
      try {
        const icon96 = await generateTrayIcon96(params.blob);
        const updatedPack: StickerPack = { ...targetPack, trayIconBlob: icon96 };
        await putPack(updatedPack);
        setPacks((prev) => prev.map((p) => (p.id === updatedPack.id ? updatedPack : p)));
      } catch {
        // Non-critical
      }
    }
  };

  const handleCreatePack = async (input: {
    name: string;
    author: string;
    trayIconBlob?: Blob | null;
  }) => {
    const newPack: StickerPack = {
      id: `pack-${Date.now()}`,
      name: input.name,
      author: input.author,
      createdAt: Date.now(),
      trayIconBlob: input.trayIconBlob ?? null,
    };
    await putPack(newPack);
    setPacks((prev) => [...prev, newPack]);
    setSettings((prev) => ({ ...prev, activePackId: newPack.id }));
  };

  const handleUpdatePackIcon = async (packId: string, trayIconBlob: Blob) => {
    const target = packs.find((p) => p.id === packId);
    if (!target) return;
    const updated = { ...target, trayIconBlob };
    await putPack(updated);
    setPacks((prev) => prev.map((p) => (p.id === packId ? updated : p)));
  };

  const handleDeletePack = async (packId: string) => {
    if (packs.length <= 1) return;
    await deletePackAndStickers(packId);
    const remaining = packs.filter((p) => p.id !== packId);
    setPacks(remaining);
    setStickers((prev) => prev.filter((s) => s.packId !== packId));
    if (settings.activePackId === packId && remaining[0]) {
      setSettings((prev) => ({ ...prev, activePackId: remaining[0].id }));
    }
    notify('تم حذف الحزمة وملصقاتها', 'info');
  };

  const handleDeleteSticker = async (stickerId: string) => {
    await deleteStickerById(stickerId);
    setStickers((prev) => prev.filter((s) => s.id !== stickerId));
    notify('تم حذف الملصق من الحزمة', 'info');
  };

  const resolvedPackId =
    packs.some((p) => p.id === settings.activePackId)
      ? settings.activePackId
      : packs[0]?.id ?? 'pack-default-arabic';

  return (
    <div
      dir="rtl"
      data-hydrated={hydrated ? 'true' : 'false'}
      className="min-h-screen bg-slate-50 dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100 transition-colors"
    >
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        theme={settings.theme}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
        totalStickers={stickers.length}
      />

      <main className="w-full">
        {activeTab === 'studio' && (
          <StudioTab
            packs={packs}
            activePackId={resolvedPackId}
            onChangeActivePack={handleChangeActivePack}
            onSaveSticker={handleSaveSticker}
            onNotify={notify}
            activeEditorMedia={activeEditorMedia}
            onConsumeEditorMedia={handleConsumeEditorMedia}
          />
        )}

        {activeTab === 'gif' && (
          <GifLibraryTab
            packs={packs}
            activePackId={resolvedPackId}
            onChangeActivePack={handleChangeActivePack}
            caughtClipboardUrl={caughtClipboardUrl}
            onClearCaughtUrl={() => setCaughtClipboardUrl(null)}
            onMarkUrlHandled={(url) => {
              lastHandledClipboardUrlRef.current = url;
            }}
            onAddSticker={async ({ blob, name, isAnimated, packId }) => {
              await handleSaveSticker({
                blob,
                name,
                isAnimated,
                packId,
                sourceType: 'gif',
              });
            }}
            onOpenInStudio={(media) => {
              setActiveEditorMedia(media);
              setActiveTab('studio');
            }}
            onNotify={notify}
          />
        )}

        {activeTab === 'packs' && (
          <PacksTab
            settings={settings}
            packs={packs}
            stickers={stickers}
            activePackId={resolvedPackId}
            onSelectPack={handleChangeActivePack}
            onCreatePack={handleCreatePack}
            onUpdatePackIcon={handleUpdatePackIcon}
            onDeletePack={handleDeletePack}
            onDeleteSticker={handleDeleteSticker}
            onGoToStudio={() => setActiveTab('studio')}
            onNotify={notify}
          />
        )}
      </main>

      <BottomNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        totalStickers={stickers.length}
      />

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSaveSettings={(next) => {
          setSettings(next);
          notify('تم حفظ الإعدادات بنجاح', 'success');
        }}
      />

      {/* Non-blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 md:bottom-6 left-4 right-4 md:left-auto md:right-6 md:max-w-md z-50 px-4 py-3 rounded-2xl shadow-xl border text-sm font-semibold flex items-center justify-between gap-3 ${
            toast.tone === 'error'
              ? 'bg-rose-950/95 border-rose-500/40 text-rose-100'
              : toast.tone === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/40 text-emerald-100'
              : 'bg-slate-900/95 border-slate-700 text-slate-100'
          }`}
        >
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
