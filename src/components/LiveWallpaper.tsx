import { memo, useCallback, useEffect, useRef, type CSSProperties } from "react";
import type { AdaptivePalette } from "../visual/themes";
import {
    extractPaletteFromMedia,
    isMediaFrameBlack,
    type WallpaperMediaKind,
} from "../visual/wallpaper";

interface Props {
    /** Object URL created/revoked by the owner (App). */
    url: string;
    kind: WallpaperMediaKind;
    blurPx: number;
    dimAmount: number;
    onPalette: (palette: AdaptivePalette) => void;
    onError?: (kind: WallpaperMediaKind) => void;
}

/**
 * Custom wallpaper background rendered in the DOM behind the transparent Three.js canvas:
 * - Static images, animated GIFs/WebP/AVIF/APNG via `<img>` (`object-cover w-full h-full`)
 * - Looping videos via `<video autoPlay loop muted playsInline>`
 * Palette is extracted reliably via a 64×64 saturation-weighted hue histogram after `img.decode()`/`onload`
 * or video `loadeddata`/`seeked` (seeking past black frame 0 automatically).
 */
export const LiveWallpaper = memo(function LiveWallpaper({ url, kind, blurPx, dimAmount, onPalette, onError }: Props) {
    const mountedRef = useRef(true);
    const currentUrlRef = useRef<string>(url);
    currentUrlRef.current = url;
    const extractedForRef = useRef<string | null>(null);
    const seekedForRef = useRef<string | null>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const onPaletteRef = useRef(onPalette);
    onPaletteRef.current = onPalette;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const commitExtraction = useCallback(
        (el: HTMLImageElement | HTMLVideoElement, targetUrl: string) => {
            if (!mountedRef.current || currentUrlRef.current !== targetUrl) return;
            if (extractedForRef.current === targetUrl) return;
            extractedForRef.current = targetUrl;
            onPaletteRef.current(extractPaletteFromMedia(el));
        },
        [],
    );

    const handleImageReady = useCallback(
        (img: HTMLImageElement, targetUrl: string) => {
            if (!mountedRef.current || currentUrlRef.current !== targetUrl || extractedForRef.current === targetUrl) {
                return;
            }
            const run = () => {
                if (!mountedRef.current || currentUrlRef.current !== targetUrl || !img.naturalWidth) return;
                commitExtraction(img, targetUrl);
            };
            if (typeof img.decode === "function") {
                void img.decode().then(run, run);
            } else {
                run();
            }
        },
        [commitExtraction],
    );

    const handleVideoLoadedData = useCallback(
        (v: HTMLVideoElement, targetUrl: string) => {
            if (currentUrlRef.current !== targetUrl) return;
            if (extractedForRef.current === targetUrl) {
                void v.play().catch(() => {});
                return;
            }
            if (v.readyState < 2 || v.videoWidth === 0) return;

            // If frame 0 is black (e.g. fade-in), seek slightly forward before sampling colors
            if (seekedForRef.current !== targetUrl && isMediaFrameBlack(v)) {
                const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 5;
                const probeTime = Math.min(0.5, dur * 0.1);
                if (probeTime > 0.02) {
                    seekedForRef.current = targetUrl;
                    try {
                        v.currentTime = probeTime;
                        return;
                    } catch {
                        // Fall through to immediate extraction if seeking is disallowed
                    }
                }
            }

            commitExtraction(v, targetUrl);
            void v.play().catch(() => {});
        },
        [commitExtraction],
    );

    const handleVideoSeeked = useCallback(
        (v: HTMLVideoElement, targetUrl: string) => {
            if (currentUrlRef.current !== targetUrl) return;
            if (v.readyState >= 2 && v.videoWidth > 0 && extractedForRef.current !== targetUrl) {
                commitExtraction(v, targetUrl);
            }
            void v.play().catch(() => {});
        },
        [commitExtraction],
    );

    useEffect(() => {
        extractedForRef.current = null;
        seekedForRef.current = null;
        // Handle already-decoded elements (e.g. StrictMode double-mount or instant cache hit)
        if (kind === "video") {
            const v = videoRef.current;
            if (v && v.readyState >= 2 && v.videoWidth > 0) {
                handleVideoLoadedData(v, url);
            }
        } else {
            const img = imgRef.current;
            if (img && img.complete && img.naturalWidth > 0) {
                handleImageReady(img, url);
            }
        }
    }, [url, kind, handleImageReady, handleVideoLoadedData]);

    const blur = Math.max(0, Math.min(44, blurPx));
    const blurred = blur > 0.25;
    const mediaStyle: CSSProperties = blurred
        ? {
              filter: `blur(${blur.toFixed(1)}px) saturate(1.08)`,
              transform: "translate3d(0, 0, 0) scale(1.06)",
              willChange: "transform",
          }
        : {
              filter: "saturate(1.04)",
              transform: "translate3d(0, 0, 0)",
              willChange: "transform",
          };

    // Same user-controlled dim veil + soft cinematic vignette + floor blend as the static compositor
    const dim = Math.max(0.06, Math.min(0.82, dimAmount));
    const veil: CSSProperties = {
        background: [
            `linear-gradient(180deg, rgba(5,7,12,0) 74%, rgba(5,7,12,${(0.08 + dim * 0.08).toFixed(3)}) 88%, rgba(4,6,11,${(0.18 + dim * 0.14).toFixed(3)}) 100%)`,
            `radial-gradient(ellipse 74% 74% at 50% 46%, rgba(6,8,14,0) 25%, rgba(6,8,14,${(0.14 + dim * 0.24).toFixed(3)}) 70%, rgba(4,6,11,${(0.34 + dim * 0.36).toFixed(3)}) 100%)`,
            `rgba(7,9,15,${(dim * 0.72).toFixed(3)})`,
        ].join(", "),
    };

    return (
        <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#0c0e16]"
            style={{ contain: "strict", willChange: "transform" }}
        >
            {kind === "video" ? (
                <video
                    ref={videoRef}
                    key={url}
                    src={url}
                    autoPlay
                    loop
                    muted
                    playsInline
                    preload="auto"
                    disablePictureInPicture
                    className="absolute inset-0 h-full w-full object-cover"
                    style={mediaStyle}
                    onLoadedData={e => handleVideoLoadedData(e.currentTarget, url)}
                    onSeeked={e => handleVideoSeeked(e.currentTarget, url)}
                    onTimeUpdate={e => {
                        const v = e.currentTarget;
                        if (
                            extractedForRef.current !== url &&
                            v.readyState >= 2 &&
                            v.videoWidth > 0 &&
                            v.currentTime >= 0.05
                        ) {
                            commitExtraction(v, url);
                        }
                    }}
                    onError={() => onError?.("video")}
                />
            ) : (
                <img
                    ref={imgRef}
                    key={url}
                    src={url}
                    alt=""
                    decoding="async"
                    draggable={false}
                    className="absolute inset-0 h-full w-full object-cover"
                    style={mediaStyle}
                    onLoad={e => handleImageReady(e.currentTarget, url)}
                    onError={() => onError?.(kind)}
                />
            )}
            <div className="absolute inset-0" style={veil} />
        </div>
    );
});
