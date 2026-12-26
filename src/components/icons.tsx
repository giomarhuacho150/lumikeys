import type { SVGProps } from "react";

const base = (p: SVGProps<SVGSVGElement>) => ({
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.65,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    ...p,
});

export const PlayIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M7.5 4.8v14.4L19 12z" fill="currentColor" stroke="none" />
    </svg>
);

export const PauseIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none" />
        <rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none" />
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

export const SlidersIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0" />
        <circle cx="16" cy="7" r="1.8" />
        <circle cx="10" cy="12" r="1.8" />
        <circle cx="18" cy="17" r="1.8" />
    </svg>
);

export const KeyboardTextIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
        <path d="M6.5 9.5h.01M10 9.5h.01M14 9.5h.01M17.5 9.5h.01M8 14.5h8" />
    </svg>
);

export const ChevronDownIcon = (p: SVGProps<SVGSVGElement>) => (
    <svg {...base(p)}>
        <path d="m6 9 6 6 6-6" />
    </svg>
);
