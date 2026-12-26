import type { SVGProps } from "react";

const base = (p: SVGProps<SVGSVGElement>) => ({
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    ...p,
});

/** Minimalist piano keys mark for the LumiKeys brand */
export const PianoBrandIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...p}>
        <rect
            x="2.5"
            y="4"
            width="19"
            height="16"
            rx="3.2"
            stroke="currentColor"
            strokeWidth="1.45"
            fill="currentColor"
            fillOpacity="0.06"
        />
        <path d="M7.25 4.5v15M12 4.5v15M16.75 4.5v15" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.28" />
        <rect x="5.85" y="4.4" width="2.8" height="9.4" rx="1" fill="currentColor" />
        <rect x="10.6" y="4.4" width="2.8" height="9.4" rx="1" fill="currentColor" />
        <rect x="15.35" y="4.4" width="2.8" height="9.4" rx="1" fill="currentColor" />
    </svg>
);

export const PlayIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M7.5 4.8v14.4L19 12z" fill="currentColor" stroke="none" />
    </svg>
);

export const PauseIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <rect x="6" y="4.8" width="4" height="14.4" rx="1.2" fill="currentColor" stroke="none" />
        <rect x="14" y="4.8" width="4" height="14.4" rx="1.2" fill="currentColor" stroke="none" />
    </svg>
);

export const CloseIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M6 6l12 12M18 6 6 18" />
    </svg>
);

export const UploadIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M12 15V4" />
        <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
        <path d="M4 17v1.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V17" />
    </svg>
);

export const ImageIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
        <circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" stroke="none" />
        <path d="m21 15.5-5.2-5.2a1.3 1.3 0 0 0-1.85 0L6.5 17.8" />
    </svg>
);

export const MusicIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M9 18V6l11-2v12" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="17.5" cy="16" r="2.5" />
    </svg>
);

export const WaitIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5V12l3 2" />
    </svg>
);

export const RefreshIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M20 11a8 8 0 0 0-14.6-4.5L3 9" />
        <path d="M3 4v5h5" />
        <path d="M4 13a8 8 0 0 0 14.6 4.5L21 15" />
        <path d="M21 20v-5h-5" />
    </svg>
);

export const RestartIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7" />
        <path d="M4 4.5v4.2h4.2" />
    </svg>
);

export const SoundFadersIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M6 20v-6M6 10V4M12 20v-9M12 7V4M18 20v-4M18 12V4" />
        <circle cx="6" cy="12" r="1.8" />
        <circle cx="12" cy="9" r="1.8" />
        <circle cx="18" cy="14" r="1.8" />
    </svg>
);

export const GearIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
);

export const EyeOffIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M3 3l18 18" />
        <path d="M10.6 10.7a2.5 2.5 0 0 0 3.2 3.2" />
        <path d="M9.4 5.3A9.6 9.6 0 0 1 12 5c5.5 0 9.5 4.8 9.5 7a11.3 11.3 0 0 1-3.1 4.4" />
        <path d="M6.4 6.7A11.3 11.3 0 0 0 2.5 12c0 2.2 4 7 9.5 7 1.3 0 2.5-.25 3.6-.7" />
    </svg>
);

export const EyeIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M2.5 12S6.2 5.5 12 5.5 21.5 12 21.5 12 17.8 18.5 12 18.5 2.5 12 2.5 12Z" />
        <circle cx="12" cy="12" r="2.7" />
    </svg>
);

export const KeyboardTextIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
        <path d="M6.5 9.5h.01M10 9.5h.01M14 9.5h.01M17.5 9.5h.01M8 14.5h8" />
    </svg>
);

export const LoopIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M17 2.5 20.5 6 17 9.5" />
        <path d="M4 11V9a3 3 0 0 1 3-3h13.5" />
        <path d="M7 21.5 3.5 18 7 14.5" />
        <path d="M20 13v2a3 3 0 0 1-3 3H3.5" />
    </svg>
);

export const TrashIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M4 7h16" />
        <path d="M9.5 4h5" />
        <path d="M6.5 7 7.4 19a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8L17.5 7" />
    </svg>
);

export const AudioWaveIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
);

export const DownloadIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M12 4v11" />
        <path d="m7.5 11.5 4.5 4.5 4.5-4.5" />
        <path d="M4 17v1.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V17" />
    </svg>
);
