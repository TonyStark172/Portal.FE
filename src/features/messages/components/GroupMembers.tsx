"use client";

import type { Key, ReactNode } from "react";
import { Chip, Description, Dropdown, Label } from "@heroui/react";
import { CrownDiamond, Ellipsis, PersonXmark, Shield, ShieldCheck } from "@gravity-ui/icons";
import type { ConversationMemberDto, ConversationRole } from "@/shared/api/generated/portalApi";
import { useLocale } from "@/shared/i18n";
import { canRemove, MAX_DEPUTIES, roleRank } from "../lib/groupRoles";

/** Leaders first, then deputies, then members; by name within each, as the reader's language sorts names. */
export const sortMembers = (members: ConversationMemberDto[], locale: string) =>
  [...members].sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.fullName.localeCompare(b.fullName, locale));

/**
 * "Trưởng nhóm" or "Phó nhóm" beside a name, as the app's other chips (HeroUI's small soft chip) with the role's icon: the
 * leader in the accent colour, a deputy quieter; a member is not marked.
 */
export function GroupRoleBadge({ role }: { role: ConversationRole }) {
  const { t } = useLocale();
  if (role === "Member") return null;
  const leader = role === "Leader";
  return (
    <Chip size="sm" variant="soft" color={leader ? "accent" : "default"} className="shrink-0">
      {leader ? <CrownDiamond aria-hidden className="size-3" /> : <ShieldCheck aria-hidden className="size-3" />}
      <Chip.Label>{t(leader ? "messages.role.leader" : "messages.role.deputy")}</Chip.Label>
    </Chip>
  );
}

export type MemberAction = "appoint" | "dismiss" | "transfer" | "remove";

type ActionItem = { id: MemberAction; label: string; icon: ReactNode; danger?: boolean; disabledReason?: string };

/**
 * What the reader may do to another member, in the order offered: the leader appoints or dismisses deputies, hands the
 * group over and removes anyone; a deputy removes members. Someone who has left the company can be neither appointed
 * nor handed the group (offered greyed out, with why), and no more deputies can be appointed once there are
 * MAX_DEPUTIES. `lead` and `manage` come from groupPermissions, so a dissolved group offers nothing.
 */
export function memberActions(
  member: ConversationMemberDto,
  { myRole, lead, manage, deputies }: { myRole: ConversationRole; lead: boolean; manage: boolean; deputies: number },
  t: (key: string) => string,
): ActionItem[] {
  const items: ActionItem[] = [];
  if (lead && member.role === "Member") {
    items.push({
      id: "appoint",
      label: t("messages.appointDeputy"),
      icon: <ShieldCheck />,
      disabledReason: !member.isActive
        ? t("messages.inactiveAccount")
        : deputies >= MAX_DEPUTIES
          ? t("messages.deputyLimit").replace("{count}", String(MAX_DEPUTIES))
          : undefined,
    });
  }
  if (lead && member.role === "Deputy") items.push({ id: "dismiss", label: t("messages.dismissDeputy"), icon: <Shield /> });
  if (lead) {
    items.push({
      id: "transfer",
      label: t("messages.transferLeadership"),
      icon: <CrownDiamond />,
      disabledReason: member.isActive ? undefined : t("messages.inactiveAccount"),
    });
  }
  if (manage && canRemove(myRole, member.role)) {
    items.push({ id: "remove", label: t("messages.removeFromGroup"), icon: <PersonXmark />, danger: true });
  }
  return items;
}

/** The "⋯" beside a member, with what the reader may do to them; render it only when there is something. */
export function MemberActionsMenu({ member, items, onAction }: {
  member: ConversationMemberDto;
  items: ActionItem[];
  onAction: (action: MemberAction) => void;
}) {
  const { t } = useLocale();
  const label = t("messages.memberActions").replace("{name}", member.fullName);
  return (
    <Dropdown>
      <Dropdown.Trigger aria-label={label} className="rounded-full p-1.5 text-muted outline-none hover:bg-default focus-visible:ring-2 focus-visible:ring-focus">
        <Ellipsis className="size-4" />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={label}
          disabledKeys={items.filter((item) => item.disabledReason).map((item) => item.id)}
          onAction={(key: Key) => onAction(key as MemberAction)}
        >
          {items.map((item) => (
            <Dropdown.Item key={item.id} id={item.id} textValue={item.label} variant={item.danger ? "danger" : undefined}>
              {/* The icon sits on the label's line, whether or not a reason follows below it. */}
              <span className="flex items-start gap-2">
                <span className={`flex h-5 shrink-0 items-center [&>svg]:size-4 ${item.danger ? "text-danger" : "text-muted"}`}>{item.icon}</span>
                <span className="flex flex-col">
                  <Label className="leading-5">{item.label}</Label>
                  {item.disabledReason && <Description>{item.disabledReason}</Description>}
                </span>
              </span>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
