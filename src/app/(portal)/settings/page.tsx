"use client";

import { Tabs } from "@heroui/react";
import { useCurrentUser } from "@/features/auth";
import { MeetingSettings, PrivacySettings } from "@/features/settings";
import { Permissions } from "@/shared/auth/permissions";
import { useLocale } from "@/shared/i18n";

/**
 * Settings, one tab per area: first the reader's own (privacy, for everyone), then the organization's, only for those
 * who may change it.
 */
export default function SettingsPage() {
  const { t } = useLocale();
  const { hasPermission } = useCurrentUser();
  const organization = hasPermission(Permissions.Organization.Update);
  return (
    <section className="flex w-full flex-col gap-4">
      <h1 className="text-xl font-semibold">{t("common.settings")}</h1>
      <Tabs className="w-full">
        <Tabs.ListContainer className="w-fit max-w-full">
          <Tabs.List aria-label={t("common.settings")}>
            <Tabs.Tab id="privacy" className="whitespace-nowrap">{t("settings.privacy.tab")}<Tabs.Indicator /></Tabs.Tab>
            {organization && <Tabs.Tab id="meetings" className="whitespace-nowrap">{t("settings.meetings.tab")}<Tabs.Indicator /></Tabs.Tab>}
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="privacy" className="pt-4"><PrivacySettings /></Tabs.Panel>
        {organization && <Tabs.Panel id="meetings" className="pt-4"><MeetingSettings /></Tabs.Panel>}
      </Tabs>
    </section>
  );
}
