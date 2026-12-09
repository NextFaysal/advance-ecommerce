"use client";

/**
 * MediaFieldButton (wave W3) — the "Choose from media library" button
 * placed BESIDE an existing image-URL text input in admin forms. The
 * text input always stays (typing/pasting a URL keeps working); this
 * button only opens MediaPicker and writes the returned URL into the
 * field's existing state setter via onSelect / onSelectMulti.
 *
 * Owns its own picker open state so call sites stay one-liners:
 *   <MediaFieldButton onSelect={(url) => setForm({ ...form, imageUrl: url })} />
 *   <MediaFieldButton mode="multi" label={...} onSelectMulti={appendRows} onSelect={() => {}} />
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { MediaPicker } from "./MediaPicker";
import { MEDIA_PICKER_STRINGS } from "./picker-strings";

export interface MediaFieldButtonProps {
  /** Single mode (and URL-tab / upload returns): the chosen URL. */
  onSelect: (url: string) => void;
  mode?: "single" | "multi";
  /** Multi mode: every chosen URL, in click order. */
  onSelectMulti?: (urls: string[]) => void;
  /** Button label override; defaults to the localised "Choose from media library". */
  label?: string;
  /** Short label (dense table cells); ignored when `label` is given. */
  short?: boolean;
  className?: string;
  disabled?: boolean;
}

export function MediaFieldButton({
  onSelect,
  mode = "single",
  onSelectMulti,
  label,
  short = false,
  className = "",
  disabled = false,
}: MediaFieldButtonProps) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_PICKER_STRINGS);
  const [open, setOpen] = useState(false);

  const text = label ?? (short ? s.chooseFromLibraryShort : s.chooseFromLibrary);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className={className}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Icon name="grid" size={16} /> {text}
      </Button>
      <MediaPicker
        open={open}
        onClose={() => setOpen(false)}
        mode={mode}
        onSelect={(url) => {
          onSelect(url);
          setOpen(false);
        }}
        onSelectMulti={
          onSelectMulti
            ? (urls) => {
                onSelectMulti(urls);
                setOpen(false);
              }
            : undefined
        }
      />
    </>
  );
}
