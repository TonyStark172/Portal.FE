"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog, Button, buttonVariants, Checkbox, Label, Radio, RadioGroup, Tooltip, toast } from "@heroui/react";
import { ArrowShapeTurnUpRight, Copy, TrashBin, Xmark } from "@gravity-ui/icons";
import type { ChatMessageDto } from "@/shared/api/generated/portalApi";
import { pluralKey, useLocale } from "@/shared/i18n";
import { forwardBlock, selectedTexts } from "../lib/selection";

/**
 * What stands in the composer's place while messages are selected, as Telegram's: [Delete] [N selected · Clear]
 * [Copy] [Forward]. Forward is held back, with why, while the selection has something that cannot be forwarded (a
 * poll, a recalled message); Copy shows when any of them has text. Delete asks first (see DeleteMessagesDialog). As on
 * Telegram Desktop, Ctrl/Cmd+C copies them and Delete asks to delete them, unless the focus is where those keys do
 * something of their own (a field, a dialog, a menu).
 */
export function SelectionBar({ messages, recallable, onClear, onForward, onDelete }: {
  /** The messages selected. */
  messages: ChatMessageDto[];
  /** How many of them the reader may recall for everyone (the rest can only be removed on their side). */
  recallable: number;
  onClear: () => void;
  onForward: () => void;
  /** Deletes them: recalling for everyone those that can be, when `forEveryone`; settles once done (or refused). */
  onDelete: (forEveryone: boolean) => Promise<unknown>;
}) {
  const { t } = useLocale();
  const [confirming, setConfirming] = useState(false);
  const count = messages.length;
  const blocked = forwardBlock(messages);
  const text = selectedTexts(messages);
  const forwardLabel = t("messages.select.forward");
  const copy = () => void navigator.clipboard.writeText(text).then(() => toast.success(t("messages.copied")));

  // Read by the keys, without listening again at each change.
  const keys = useRef({ copy, text, confirming });
  useEffect(() => {
    keys.current = { copy, text, confirming };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || ownKeys(document.activeElement)) return;
      const { copy, text, confirming } = keys.current;
      const shortcut = event.ctrlKey || event.metaKey;
      if (shortcut && !event.shiftKey && event.key.toLowerCase() === "c") {
        // Text selected on the page is the browser's to copy.
        if (!text || !getSelection()?.isCollapsed) return;
        event.preventDefault();
        copy();
      } else if (!shortcut && !event.shiftKey && (event.key === "Delete" || event.key === "Backspace")) {
        if (confirming) return;
        event.preventDefault();
        setConfirming(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div role="group" aria-label={t("messages.select.toolbar")} data-testid="selection-bar" className="@container flex items-center gap-2 border-t border-separator px-3 py-2.5">
      <Button variant="danger-soft" onPress={() => setConfirming(true)}>
        <TrashBin className="size-4" />
        <span className="@max-lg:sr-only">{t("messages.select.delete")}</span>
      </Button>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
        <span role="status" className="truncate text-sm font-medium">
          {t(pluralKey("messages.select.count", count)).replace("{count}", String(count))}
        </span>
        <Tooltip delay={400}>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t("messages.select.clear")} onPress={onClear}>
            <Xmark className="size-4" />
          </Button>
          <Tooltip.Content>{t("messages.select.clear")}</Tooltip.Content>
        </Tooltip>
      </div>
      {text && (
        <Button variant="secondary" onPress={copy}>
          <Copy className="size-4" />
          <span className="@max-lg:sr-only">{t("messages.select.copy")}</span>
        </Button>
      )}
      {blocked ? (
        // Held back but still reachable (focus, pointer), so it can say why.
        <Tooltip delay={0}>
          <Tooltip.Trigger
            aria-label={forwardLabel}
            aria-disabled="true"
            aria-description={t(blocked)}
            data-testid="forward-selected"
            className={`${buttonVariants({ variant: "primary" })} cursor-not-allowed opacity-50`}
            onClick={() => toast.warning(t(blocked))}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toast.warning(t(blocked));
              }
            }}
          >
            <ArrowShapeTurnUpRight className="size-4" />
            <span className="@max-lg:sr-only">{forwardLabel}</span>
          </Tooltip.Trigger>
          <Tooltip.Content>{t(blocked)}</Tooltip.Content>
        </Tooltip>
      ) : (
        <Button data-testid="forward-selected" onPress={onForward}>
          <ArrowShapeTurnUpRight className="size-4" />
          <span className="@max-lg:sr-only">{forwardLabel}</span>
        </Button>
      )}
      {confirming && (
        <DeleteMessagesDialog
          count={count}
          recallable={recallable}
          onConfirm={(forEveryone) => onDelete(forEveryone).finally(() => setConfirming(false))}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** Whether the focus is where Ctrl+C or Delete does something of its own: a field, a dialog, a menu. */
function ownKeys(focused: Element | null): boolean {
  if (!focused || focused === document.body) return false;
  if (focused.closest("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]:not([contenteditable=false])")) return true;
  return focused.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]") !== null;
}

/**
 * Asks before deleting the selected messages, as Telegram's: when every one can be recalled, whether for everyone (the
 * default) or only on the reader's side; when some can, says how many and lets the reader tick to recall those (unticked
 * by default, as Telegram's "Unsend my messages": the rest go on their side only); when none can, says they go on the
 * reader's side only.
 */
export function DeleteMessagesDialog({ count, recallable, onConfirm, onClose }: {
  count: number;
  recallable: number;
  onConfirm: (forEveryone: boolean) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [choice, setChoice] = useState<"everyone" | "me">("everyone");
  const [recallSome, setRecallSome] = useState(false);
  const [pending, setPending] = useState(false);
  const all = recallable > 0 && recallable === count;
  const some = recallable > 0 && recallable < count;
  const forEveryone = all ? choice === "everyone" : some && recallSome;

  const confirm = () => {
    setPending(true);
    void onConfirm(forEveryone).finally(() => setPending(false));
  };

  return (
    <AlertDialog.Backdrop isOpen isDismissable={!pending} isKeyboardDismissDisabled={pending} onOpenChange={(isOpen) => !isOpen && !pending && onClose()}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-sm" data-testid="delete-selected">
          <AlertDialog.Header>
            <AlertDialog.Icon status="danger" />
            <AlertDialog.Heading>{t(pluralKey("messages.select.deleteTitle", count)).replace("{count}", String(count))}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="flex flex-col gap-3">
            {all && (
              <RadioGroup value={choice} onChange={(value) => setChoice(value as "everyone" | "me")} isDisabled={pending}>
                <Label className="sr-only">{t("messages.select.deleteHow")}</Label>
                <Radio value="everyone">
                  <Radio.Content>
                    <Radio.Control><Radio.Indicator /></Radio.Control>
                    {t("messages.select.recallAll")}
                  </Radio.Content>
                </Radio>
                <Radio value="me">
                  <Radio.Content>
                    <Radio.Control><Radio.Indicator /></Radio.Control>
                    {t("messages.select.hideAll")}
                  </Radio.Content>
                </Radio>
              </RadioGroup>
            )}
            {some && (
              <>
                <p>
                  {t("messages.select.recallSome").replace("{k}", String(recallable)).replace("{n}", String(count))}
                </p>
                <Checkbox isSelected={recallSome} onChange={setRecallSome} isDisabled={pending}>
                  <Checkbox.Content className="cursor-pointer gap-2">
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    {t("messages.select.recallSomeOption").replace("{k}", String(recallable))}
                  </Checkbox.Content>
                </Checkbox>
              </>
            )}
            {recallable === 0 && <p>{t(pluralKey("messages.select.hideOnly", count))}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button slot="close" variant="tertiary" isDisabled={pending}>{t("messages.cancel")}</Button>
            <Button variant="danger" isPending={pending} onPress={confirm}>
              {recallable === 0 ? t("messages.select.hideOnlyAction") : t("messages.select.confirm")}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
