import React from "react";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import { updateEnhancerPreferences, useEnhancerPreferences } from "../preferences";

interface ComposerPillProps {
  title?: string;
  label: string;
  icon?: string;
  onPress?: () => void;
}

/**
 * One-click composer pill to hide or reveal intermediate tool calls, reasoning
 * summaries, and checklists without leaving the chat.
 */
export function ProcessVisibilityPill() {
  const preferences = useEnhancerPreferences();
  const ComposerPill = (
    PluginUi as { ComposerPill?: React.ComponentType<ComposerPillProps> }
  ).ComposerPill;
  if (typeof ComposerPill !== "function") return null;

  const hidden = preferences.hideProcess;
  return (
    <ComposerPill
      title="工作过程"
      label={hidden ? "过程已隐藏" : "显示过程"}
      icon={hidden ? "EyeOff" : "Eye"}
      onPress={() => {
        void updateEnhancerPreferences({ hideProcess: !hidden });
      }}
    />
  );
}
