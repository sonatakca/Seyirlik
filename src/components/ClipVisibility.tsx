import { useState } from "react";
import { Globe, Link2, Lock } from "lucide-react";
import { useLanguage } from "../i18n/LanguageContext";
import {
  setClipVisibility,
  type ClipDto,
  type ClipVisibility,
} from "../lib/clipsApi";

const options = ["public", "unlisted", "private"] as const;
const icons = { public: Globe, unlisted: Link2, private: Lock };
const hints = {
  public: "clips.publicHint",
  unlisted: "clips.unlistedHint",
  private: "clips.privateHint",
} as const;

export function VisibilityPicker({
  value,
  onChange,
  disabled,
  compact = false,
}: {
  value: ClipVisibility;
  onChange: (value: ClipVisibility) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const { t } = useLanguage();
  const Icon = icons[value];
  return (
    <div className="space-y-1">
      <label className="flex min-h-9 items-center gap-2 text-sm font-semibold text-white/80">
        <Icon size={15} aria-hidden="true" />
        <span className="mr-auto">{t("clips.visibility")}</span>
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as ClipVisibility)}
          title={t(hints[value])}
          className="h-9 rounded-full border border-white/15 bg-zinc-900 px-3 text-xs font-bold text-white focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {t(`clips.${option}`)}
            </option>
          ))}
        </select>
      </label>
      {!compact && (
        <p className="text-xs font-medium text-white/60">{t(hints[value])}</p>
      )}
    </div>
  );
}

export function ClipVisibilityControl({
  clip,
  onChanged,
  disabled,
}: {
  clip: ClipDto;
  onChanged: (clip: ClipDto) => void;
  disabled: boolean;
}) {
  const { t } = useLanguage();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!clip.canEditClip) return null;
  async function change(visibility: ClipVisibility) {
    if (visibility === clip.visibility || saving) return;
    if (
      (visibility === "public" || clip.visibility === "private") &&
      !window.confirm(t(hints[visibility]) + " " + t("clips.confirmVisibility"))
    )
      return;
    setSaving(true);
    setFailed(false);
    try {
      onChanged(await setClipVisibility(clip.id, visibility));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div>
      <VisibilityPicker
        compact
        value={clip.visibility}
        onChange={change}
        disabled={disabled || saving}
      />
      {failed && (
        <p role="alert" className="text-xs text-red-200">
          {t("clips.visibilityFailed")}
        </p>
      )}
    </div>
  );
}
