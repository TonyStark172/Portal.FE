"use client";

import { useEffect, useMemo, useState } from "react";
import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { nextExpiry, withoutExpired } from "../lib/autoDelete";

/** The longest a timer can wait (setTimeout's limit): one further off is set again when it fires. */
const MAX_DELAY = 2 ** 31 - 1;

type Expiring = Partial<Pick<ChatMessageDto, "expiresAt">>;

/**
 * The messages whose time has not come (see autoDelete): one that expires leaves at that moment, without waiting for the
 * server to delete it. A single timer waits for the next one to go, set again as the messages change.
 */
export function useUnexpired<T extends Expiring>(messages: T[]): T[];
export function useUnexpired<T extends Expiring>(messages: T[] | undefined): T[] | undefined;
export function useUnexpired<T extends Expiring>(messages: T[] | undefined): T[] | undefined {
  const [now, setNow] = useState(() => Date.now());
  const next = useMemo(() => (messages ? nextExpiry(messages, now) : null), [messages, now]);
  useEffect(() => {
    if (next === null) return;
    // One that went before the clock was last moved (it came later) is due at once.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, next - Date.now()), MAX_DELAY));
    return () => clearTimeout(timer);
  }, [next]);
  return useMemo(() => messages && withoutExpired(messages, now), [messages, now]);
}
