import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { player } from "../player/player";

interface Props {
    enabled: boolean;
    accentHex: string;
}

interface ComboState {
    hasSong: boolean;
    combo: number;
    hits: number;
    maxCombo: number;
    accuracy: number;
}

function readComboState(): ComboState {
    return {
        hasSong: player.song !== null,
        combo: player.combo,
        hits: player.hits,
        maxCombo: player.maxCombo,
        accuracy: player.accuracy,
    };
}

type Tier = 0 | 1 | 2 | 3;

const tierOf = (combo: number): Tier => (combo >= 50 ? 3 : combo >= 25 ? 2 : combo >= 10 ? 1 : 0);
const TIER_TAG: Record<Tier, string> = { 0: "COMBO", 1: "COMBO", 2: "COMBO", 3: "ON FIRE" };

/** Returns the latest milestone key so the shimmer/pulse ring fires on every tier-up & milestone (10, 15, 25, 30, 50, 75...). */
function milestoneKey(combo: number): number {
    if (combo < 10) return 0;
    if (combo >= 50) return 50 + Math.floor((combo - 50) / 25) * 25;
    if (combo >= 30) return 30;
    if (combo >= 25) return 25;
    if (combo >= 15) return 15;
    return 10;
}

/** Only combos at or above this value play the shake/fade break animation when dropping to 0. */
const BREAK_FROM = 5;
const BREAK_MS = 640;

/**
 * Floating kinetic streak stage (upper-right open area, below the top bar, never over the piano keys).
 * Subscribes directly to `player` combo stats so practice hits/misses never re-render App or sibling HUD panels.
 * Pure DOM/CSS transforms + opacity — deliberately NO backdrop-filter so the 60 FPS WebGL stays silky.
 */
export const ComboHud = memo(function ComboHud({ enabled, accentHex }: Props) {
    const [stats, setStats] = useState<ComboState>(readComboState);

    useEffect(() => {
        if (!enabled) return undefined;
        const sync = () => {
            const next = readComboState();
            setStats(prev =>
                prev.hasSong === next.hasSong &&
                prev.combo === next.combo &&
                prev.hits === next.hits &&
                prev.maxCombo === next.maxCombo &&
                prev.accuracy === next.accuracy
                    ? prev
                    : next,
            );
        };
        sync();
        return player.subscribe(sync);
    }, [enabled]);

    const visible = enabled && stats.hasSong;
    const { combo, hits, maxCombo, accuracy } = stats;
    const prevComboRef = useRef(combo);
    const [brokenFrom, setBrokenFrom] = useState<number | null>(null);

    useEffect(() => {
        const prev = prevComboRef.current;
        prevComboRef.current = combo;
        if (!visible || hits <= 0) {
            setBrokenFrom(null);
            return undefined;
        }
        if (combo === 0 && prev >= BREAK_FROM) {
            setBrokenFrom(prev);
            const t = window.setTimeout(() => setBrokenFrom(null), BREAK_MS);
            return () => window.clearTimeout(t);
        }
        if (combo > 0) setBrokenFrom(null);
        return undefined;
    }, [combo, hits, visible]);

    if (!visible || hits <= 0) return null;

    const breaking = brokenFrom !== null;
    const showStreak = breaking || combo > 0;
    const shown = breaking ? brokenFrom : combo;
    const tier = tierOf(shown);
    const milestone = !breaking ? milestoneKey(combo) : 0;

    return (
        <div
            role="status"
            aria-live="off"
            aria-label={`Racha ×${combo}, ${hits} aciertos, ${accuracy}% de precisión, racha máxima ×${maxCombo}`}
            title={`Racha máx. ×${maxCombo}`}
            className="lumi-combo pointer-events-none fixed right-4 top-[72px] z-20 flex select-none flex-col items-end sm:right-7"
            style={{ "--combo-accent": accentHex } as CSSProperties}
        >
            {showStreak && (
                <div className={`lumi-combo-stage tier-${tier} ${breaking ? "is-breaking" : ""}`}>
                    {tier >= 2 && <span className="lumi-combo-aura" aria-hidden="true" />}
                    {milestone > 0 && <span key={`ring-${milestone}`} className="lumi-combo-ring" aria-hidden="true" />}

                    <span className="lumi-combo-tag">{TIER_TAG[tier]}</span>

                    <span
                        key={breaking ? `break-${brokenFrom}` : `c-${combo}`}
                        className={`lumi-combo-row ${!breaking ? "lumi-combo-kick" : ""}`}
                        style={{ "--kick": combo % 2 === 0 ? "-4deg" : "4deg" } as CSSProperties}
                    >
                        <span className="lumi-combo-x">×</span>
                        <span className="lumi-combo-num text-4xl font-black leading-none tracking-tight tabular-nums sm:text-5xl">
                            {shown}
                        </span>
                    </span>
                </div>
            )}

            <span className={`lumi-combo-stats text-xs font-medium text-white/85 ${showStreak ? "mt-1.5" : ""}`}>
                {hits} {hits === 1 ? "acierto" : "aciertos"} · {accuracy}%
            </span>
        </div>
    );
});
