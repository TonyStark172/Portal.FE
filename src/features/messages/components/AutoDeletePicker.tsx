"use client";

import { useState } from "react";
import { Label, ListBox, Radio, RadioGroup, Select } from "@heroui/react";
import { useLocale } from "@/shared/i18n";
import { AUTO_DELETE_CHOICES, AUTO_DELETE_PRESETS, autoDeleteLabel } from "../lib/autoDelete";

const OTHER = "other";

/**
 * An auto-delete time to choose, as Telegram's: off, a day, a week, a month, or "Other…", which opens every time the
 * server takes (1–6 days, 1–3 weeks, 1–6 months, a year). Shows `value` and calls `onChoose` with the seconds picked;
 * saving is the caller's. Used for a conversation's own time and for the default of the conversations one creates.
 */
export function AutoDeletePicker({ value, onChoose, label }: {
  value: number;
  onChoose: (seconds: number) => void;
  /** What the choices are for, for assistive technology. */
  label: string;
}) {
  const { t } = useLocale();
  // "Other…" picked: the full list shows, whatever the time is.
  const [otherOpen, setOtherOpen] = useState(false);
  const showOther = otherOpen || !AUTO_DELETE_PRESETS.includes(value);

  const choose = (seconds: number) => {
    if (seconds !== value) onChoose(seconds);
  };

  return (
    <>
      <RadioGroup
        variant="secondary"
        aria-label={label}
        value={showOther ? OTHER : String(value)}
        onChange={(picked) => {
          if (picked === OTHER) return setOtherOpen(true);
          setOtherOpen(false);
          choose(Number(picked));
        }}
        className="gap-0"
      >
        {[...AUTO_DELETE_PRESETS.map((seconds) => ({ value: String(seconds), label: autoDeleteLabel(seconds, t) })), { value: OTHER, label: t("messages.autoDelete.other") }]
          .map((option) => (
            <Radio key={option.value} value={option.value} className="rounded-xl px-2 py-1.5 hover:bg-default">
              <Radio.Content className="flex min-h-8 w-full cursor-pointer items-center gap-3 text-sm">
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                {option.label}
              </Radio.Content>
            </Radio>
          ))}
      </RadioGroup>
      {showOther && (
        <Select
          fullWidth
          variant="secondary"
          className="mt-2 px-2"
          placeholder={t("messages.autoDelete.otherPlaceholder")}
          selectedKey={value > 0 ? String(value) : null}
          onSelectionChange={(key) => {
            if (key !== null) choose(Number(key));
          }}
        >
          <Label className="text-xs text-muted">{t("messages.autoDelete.otherLabel")}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover>
            <ListBox>
              {AUTO_DELETE_CHOICES.map((seconds) => (
                <ListBox.Item key={seconds} id={String(seconds)} textValue={autoDeleteLabel(seconds, t)}>
                  {autoDeleteLabel(seconds, t)}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      )}
    </>
  );
}
