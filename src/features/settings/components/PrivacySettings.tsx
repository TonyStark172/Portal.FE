"use client";
import { useId, useState, type ReactNode } from "react";
import { Button, Label, Radio, RadioGroup, Skeleton, toast } from "@heroui/react";
// Straight from their modules, not the messages feature's index: that one brings the whole messages page along.
import { AutoDeletePicker } from "@/features/messages/components/AutoDeletePicker";
import { autoDeleteLabel } from "@/features/messages/lib/autoDelete";
import { useAppDispatch } from "@/core/hooks";
import {
  portalApi,
  useGetMyPrivacySettingsQuery,
  useUpdateMyPrivacySettingsMutation,
  type LastSeenVisibility,
  type PrivacySettingsDto,
} from "@/shared/api/generated/portalApi";
import { toApiProblem } from "@/shared/api/problem";
import { useLocale } from "@/shared/i18n";

/** Settings being saved: what they will be, and the request that saves them (a later one wins). */
type Pending = { values: PrivacySettingsDto; request: object };

const VISIBILITIES: { value: LastSeenVisibility; key: string }[] = [
  { value: "Everyone", key: "settings.privacy.lastSeen.everyone" },
  { value: "Nobody", key: "settings.privacy.lastSeen.nobody" },
];

/**
 * The reader's own privacy, as Telegram's Settings → Privacy: who sees when they were last active (everyone, or nobody,
 * who then see an approximate "active recently"; reciprocal, so hiding one's own hides the others' too), and the
 * auto-delete time given to the conversations they create from now on. Each is saved the moment it is chosen and shown
 * at once, and goes back (with why) when the server refuses; the server takes both together, so each change sends the
 * other as it stands.
 */
export function PrivacySettings() {
  const { t } = useLocale();
  const dispatch = useAppDispatch();
  const { currentData, isError, refetch } = useGetMyPrivacySettingsQuery();
  const [update] = useUpdateMyPrivacySettingsMutation();
  const [pending, setPending] = useState<Pending | null>(null);
  const settings = pending?.values ?? currentData;

  if (!settings) {
    return isError ? (
      <div role="alert" className="flex items-center gap-3 text-sm text-danger">
        {t("settings.privacy.loadFailed")}
        <Button size="sm" variant="secondary" onPress={() => void refetch()}>{t("settings.privacy.retry")}</Button>
      </div>
    ) : (
      <div className="flex flex-col gap-6" aria-busy>
        <Skeleton className="h-48 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  }

  async function change(patch: Partial<PrivacySettingsDto>, done: string) {
    const values = { ...settings!, ...patch };
    const request = {};
    setPending({ values, request });
    // A later change is left alone.
    const settle = () => setPending((current) => (current?.request === request ? null : current));
    try {
      await update({ updateMyPrivacySettingsCommand: values }).unwrap();
      dispatch(portalApi.util.updateQueryData("getMyPrivacySettings", undefined, () => values));
      settle();
      toast.success(done);
    } catch (failure) {
      settle();
      toast.danger(toApiProblem(failure).detail ?? t("common.genericError"));
    }
  }

  const chooseVisibility = (lastSeenVisibility: LastSeenVisibility) => {
    if (lastSeenVisibility === settings.lastSeenVisibility) return;
    void change({ lastSeenVisibility }, t(lastSeenVisibility === "Nobody" ? "settings.privacy.lastSeen.nobodyDone" : "settings.privacy.lastSeen.everyoneDone"));
  };
  const chooseAutoDelete = (defaultAutoDeleteSeconds: number) =>
    void change({ defaultAutoDeleteSeconds }, defaultAutoDeleteSeconds > 0
      ? t("settings.privacy.autoDelete.setDone").replace("{duration}", autoDeleteLabel(defaultAutoDeleteSeconds, t))
      : t("settings.privacy.autoDelete.offDone"));

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <Section title={t("settings.privacy.lastSeen.title")}>
        <RadioGroup
          variant="secondary"
          value={settings.lastSeenVisibility}
          onChange={(value) => chooseVisibility(value as LastSeenVisibility)}
          className="gap-0"
        >
          <Label className="px-2 pb-1 text-sm text-muted">{t("settings.privacy.lastSeen.question")}</Label>
          {VISIBILITIES.map((option) => (
            <Radio key={option.value} value={option.value} className="rounded-xl px-2 py-1.5 hover:bg-default">
              <Radio.Content className="flex min-h-8 w-full cursor-pointer items-center gap-3 text-sm">
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                {t(option.key)}
              </Radio.Content>
            </Radio>
          ))}
        </RadioGroup>
        <div className="flex flex-col gap-1.5 px-2 text-xs text-muted">
          <p>{t("settings.privacy.lastSeen.hint")}</p>
          <p>{t("settings.privacy.lastSeen.reciprocal")}</p>
        </div>
      </Section>
      <Section title={t("settings.privacy.autoDelete.title")}>
        <p className="px-2 text-sm text-muted">{t("settings.privacy.autoDelete.question")}</p>
        <div>
          <AutoDeletePicker value={settings.defaultAutoDeleteSeconds} onChoose={chooseAutoDelete} label={t("settings.privacy.autoDelete.question")} />
        </div>
        <p className="px-2 text-xs text-muted">{t("settings.privacy.autoDelete.hint")}</p>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
      <h2 id={heading} className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
