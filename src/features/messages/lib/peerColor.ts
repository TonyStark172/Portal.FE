import type { CSSProperties } from "react";

/** How many colours people's names are drawn in (the `--peer-N` variables of globals.css), as on Telegram. */
export const PEER_COLORS = 7;

/**
 * The colour a person's name (and a quote from them) is drawn in: always the same for the same person. Someone whose
 * account is gone (null) takes the first.
 */
export const peerColorIndex = (userId: number | null) => (((userId ?? 0) % PEER_COLORS) + PEER_COLORS) % PEER_COLORS;

/** As a style: `--peer` set to the person's colour, for what is drawn in it. */
export const peerStyle = (userId: number | null): CSSProperties => ({ "--peer": `var(--peer-${peerColorIndex(userId)})` }) as CSSProperties;
