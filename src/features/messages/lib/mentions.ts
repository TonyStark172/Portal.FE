import type { ChatMentionDto, ConversationMemberDto } from "@/shared/api/generated/portalApi";
import { foldVietnamese, matchesVietnamese } from "@/shared/lib/vietnameseSearch";

/**
 * Mentions in a chat message, as Telegram's: the text stays plain, and each mention is a range of it ({ userId, offset,
 * length }, in UTF-16 code units: JavaScript string indices) that starts with "@". `userId: null` is "@all", the whole
 * group. The server keeps them in groups only, for current members other than the writer, "@all" for the leader and the
 * deputies only and once, at most MAX_MENTIONS of them.
 */
export type Mention = ChatMentionDto;

/** As the server's ConversationRules.MaxMentions. */
export const MAX_MENTIONS = 50;

/** What "@all" writes in the text. */
export const ALL_MENTION_TEXT = "@all";

/** The longest a query after "@" is looked up for (a full name, with its spaces). */
const MAX_QUERY_LENGTH = 40;

/**
 * The mentions that fit `text`: inside it, not empty, starting with "@", none overlapping one before it (the first one
 * wins), in order. What a message from the server or a saved draft brings may be stale or wrong: what does not fit is
 * left out rather than drawn wrong.
 */
export function validMentions(text: string, mentions: readonly Mention[] | null | undefined): Mention[] {
  if (!mentions?.length) return [];
  const sorted = mentions
    .filter(
      (m) =>
        Number.isInteger(m.offset) && Number.isInteger(m.length) && m.offset >= 0 && m.length > 0 &&
        m.offset + m.length <= text.length && text[m.offset] === "@",
    )
    .sort((a, b) => a.offset - b.offset);
  const kept: Mention[] = [];
  let end = 0;
  for (const mention of sorted) {
    if (mention.offset < end) continue;
    kept.push({ userId: mention.userId, offset: mention.offset, length: mention.length });
    end = mention.offset + mention.length;
  }
  return kept;
}

/**
 * The mentions once `before` became `after` by one edit (typing, deleting, pasting, an emoji put in): the edit is where
 * the two differ (their common start and end taken off); mentions before it stay, those after it move with the text, and
 * any it touched are dropped, so changing a letter of a name takes the mention away, as on Telegram. `caret`, where the
 * caret is after the edit, settles where it was when the text around it repeats ("@Ann" losing an "n").
 */
export function shiftMentions(before: string, after: string, mentions: readonly Mention[], caret?: number | null): Mention[] {
  if (before === after || mentions.length === 0) return [...mentions];
  const shortest = Math.min(before.length, after.length);
  let suffix = 0;
  while (suffix < shortest && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  // The edit ends at the caret, at the latest.
  if (caret != null && caret >= 0 && caret <= after.length) suffix = Math.min(suffix, after.length - caret);
  let prefix = 0;
  const prefixLimit = shortest - suffix;
  while (prefix < prefixLimit && before[prefix] === after[prefix]) prefix++;
  const start = prefix;
  const oldEnd = before.length - suffix;
  const delta = after.length - before.length;
  const kept: Mention[] = [];
  for (const mention of mentions) {
    if (mention.offset + mention.length <= start) kept.push(mention);
    else if (mention.offset >= oldEnd) kept.push({ ...mention, offset: mention.offset + delta });
    // Otherwise the edit touched it: it is gone.
  }
  return kept;
}

/** The mentions of `text` once it is trimmed (as a message is sent): moved by the blank cut from its start. */
export function trimMentions(text: string, mentions: readonly Mention[]): { content: string; mentions: Mention[] } {
  const content = text.trim();
  const lead = text.length - text.trimStart().length;
  return {
    content,
    mentions: validMentions(content, mentions.map((m) => ({ ...m, offset: m.offset - lead }))),
  };
}

/** The mention whose end is exactly at `index` (the caret just after it), if any. */
export const mentionEndingAt = (mentions: readonly Mention[], index: number) =>
  mentions.find((m) => m.offset + m.length === index);

/**
 * The "@…" being typed where the caret is: an "@" at the start of the text or after a blank, not inside a mention,
 * followed by what is typed after it up to the caret (no line break, a name's length at most). Null when there is none.
 */
export function mentionQuery(
  text: string,
  caret: number | null,
  mentions: readonly Mention[],
): { at: number; query: string } | null {
  if (caret === null || caret < 1 || caret > text.length) return null;
  const from = Math.max(0, caret - MAX_QUERY_LENGTH - 1);
  for (let at = caret - 1; at >= from; at--) {
    const character = text[at];
    if (character === "\n") return null;
    if (character !== "@") continue;
    if (at > 0 && !/\s/.test(text[at - 1])) continue;
    if (mentions.some((m) => at >= m.offset && at < m.offset + m.length)) return null;
    const query = text.slice(at + 1, caret);
    // A blank straight after "@" is not a mention being written.
    if (/^\s/.test(query)) return null;
    return { at, query };
  }
  return null;
}

export type MentionCandidate =
  | { kind: "all" }
  | { kind: "member"; member: ConversationMemberDto };

const ALL_NAMES = ["all", "tất cả", "mọi người", "everyone", "cả nhóm"];

/**
 * Whom "@query" may mention: the members (but the reader and those whose account is closed) whose name matches what is
 * typed, whatever its accents and case (or by initials); for the leader and the deputies, first "@all" when it matches
 * and is not there yet. Names starting with what is typed (a word of them) come first.
 */
export function mentionCandidates(
  query: string,
  { members, myId, canMentionAll, mentions }: {
    members: readonly ConversationMemberDto[];
    myId: number | undefined;
    canMentionAll: boolean;
    mentions: readonly Mention[];
  },
): MentionCandidate[] {
  const typed = query.trim();
  const matching = members.filter((m) => m.userId !== myId && m.isActive && matchesVietnamese(m.fullName, typed));
  const folded = foldVietnamese(typed);
  const startsWord = (name: string) => !!folded && foldVietnamese(name).split(/\s+/).some((word) => word.startsWith(folded));
  const ordered = [...matching.filter((m) => startsWord(m.fullName)), ...matching.filter((m) => !startsWord(m.fullName))];
  const candidates: MentionCandidate[] = ordered.map((member) => ({ kind: "member", member }));
  const allThere = mentions.some((m) => m.userId === null);
  if (canMentionAll && !allThere && ALL_NAMES.some((name) => matchesVietnamese(name, typed))) candidates.unshift({ kind: "all" });
  return candidates;
}

/** What picking a candidate writes in place of "@query": "@Full Name" or "@all" (a space follows it). */
export const candidateText = (candidate: MentionCandidate) =>
  candidate.kind === "all" ? ALL_MENTION_TEXT : `@${candidate.member.fullName}`;
