import React, { useMemo, useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { Glyph } from "./glyph";
import { radius } from "./theme-tokens";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { unselectable } from "./selection";
import type { ImageFile } from "../image-file";
import { markdownImage } from "../markdown-image-source";

interface ImagePreviewProps {
  /** The path as the tool reported it, selector and all. */
  path: string;
  /** Null while the daemon is still reading the file. */
  file: ImageFile | null;
  tokens: ExtendedThemeTokens;
  /** Shows the file in the machine's own file manager. */
  onReveal?: () => void;
  /** Compact thumbnail layout used when multiple images sit side by side. */
  compact?: boolean;
}

const HASH_STEM_RE =
  /^(?:[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Replaces meaningless content-hash filenames with a concise label. */
export function formatImageLabel(path: string): string {
  const base = path.split(/[/\\]/).pop() || path;
  const stem = base.replace(/\.[^.]+$/, "");
  if (HASH_STEM_RE.test(stem)) return "图片";
  return base;
}

export interface ImagePreviewBox {
  cardWidth: number;
  frameWidth: number | null;
  frameHeight: number | null;
  maxHeight: number;
}

/**
 * Computes a proportional preview size that keeps tall or wide images compact
 * while leaving full-resolution zoom to Paseo's native image viewer on click.
 */
export function computeImagePreviewBox(
  width: number | null | undefined,
  height: number | null | undefined,
  compact: boolean,
): ImagePreviewBox {
  const maxWidth = compact ? 220 : 400;
  const maxHeight = compact ? 155 : 250;
  const minCardWidth = compact ? 172 : 220;
  const padding = compact ? 6 : 8;

  if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    const frameWidth = Math.max(48, Math.round(width * scale));
    const frameHeight = Math.max(48, Math.round(height * scale));
    const cardWidth = Math.max(
      minCardWidth,
      Math.min(maxWidth + padding * 2, frameWidth + padding * 2),
    );
    return { cardWidth, frameWidth, frameHeight, maxHeight };
  }

  return {
    cardWidth: maxWidth + padding * 2,
    frameWidth: null,
    frameHeight: null,
    maxHeight,
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A read of an image, drawn as the image.
 *
 * The reader hands the timeline a placeholder line rather than bytes, so
 * without this an image file renders as an empty code block with a language
 * badge — text chrome around nothing. The bytes come from the plugin's own
 * daemon-side RPC, which is the only side that can reach the file.
 *
 * The picture itself is drawn by Paseo's markdown renderer, so pressing it
 * opens the host's own image viewer with zoom and pan.
 */
export function ImagePreview({
  path,
  file,
  tokens,
  onReveal,
  compact = false,
}: ImagePreviewProps) {
  const [shown, setShown] = useState(true);
  const displayLabel = useMemo(() => formatImageLabel(path), [path]);
  const box = useMemo(
    () => computeImagePreviewBox(file?.width, file?.height, compact),
    [file?.width, file?.height, compact],
  );

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: {
          alignSelf: "flex-start",
          width: box.cardWidth,
          maxWidth: "100%",
          borderRadius: radius.block,
          borderWidth: 1,
          borderColor: tokens.borderSubtle,
          backgroundColor: tokens.surface0,
          overflow: "hidden",
        },
        header: {
          flexDirection: "row",
          alignItems: "center",
          gap: compact ? 5 : 6,
          paddingHorizontal: compact ? 8 : 9,
          paddingVertical: compact ? 5 : 6,
          backgroundColor: tokens.surface1,
          borderBottomWidth: shown && file?.uri ? 1 : 0,
          borderBottomColor: tokens.borderSubtle,
        },
        path: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(compact ? 11 : 11.5),
          color: tokens.accent,
          textDecorationLine: "underline",
          flexShrink: 1,
          minWidth: 0,
        },
        plainPath: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(compact ? 11 : 11.5),
          color: tokens.foregroundMuted,
          flexShrink: 1,
          minWidth: 0,
        },
        chips: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
        chip: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(10),
          color: tokens.foregroundSubtle,
          backgroundColor: tokens.surface2,
          paddingHorizontal: 5,
          paddingVertical: 1,
          borderRadius: radius.chip,
          ...unselectable,
        },
        eye: {
          flexDirection: "row",
          alignItems: "center",
          gap: 3,
          paddingHorizontal: compact ? 5 : 6,
          paddingVertical: 2,
          borderRadius: radius.chip,
          backgroundColor: tokens.surface2,
        },
        eyeLabel: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(10),
          fontWeight: "500",
          color: tokens.foregroundMuted,
          ...unselectable,
        },
        spacer: { flex: 1, minWidth: 4 },
        canvas: {
          padding: compact ? 6 : 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: tokens.surface0,
        },
        frame: box.frameWidth
          ? {
              width: box.frameWidth,
              maxWidth: "100%",
              alignSelf: "center",
            }
          : {
              width: "100%",
              maxHeight: box.maxHeight,
              overflow: "hidden",
            },
        message: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(11.5),
          color: tokens.foregroundMuted,
          padding: 8,
        },
      }),
    [tokens, box.cardWidth, box.frameWidth, box.maxHeight, compact, shown, file?.uri],
  );

  const chips: string[] = [];
  const narrowCard = compact || box.cardWidth <= 240;
  if (narrowCard) {
    if (file?.width && file.height) chips.push(`${file.width}×${file.height}`);
    else if (file?.bytes) chips.push(formatBytes(file.bytes));
  } else {
    if (file?.width && file.height) chips.push(`${file.width} × ${file.height}`);
    if (file?.bytes) chips.push(formatBytes(file.bytes));
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Glyph name="Image" size={12} color={tokens.foregroundMuted} />
        {onReveal ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`查看图片 ${displayLabel}`}
            onPress={onReveal}
            style={{ flexShrink: 1, minWidth: 0 }}
          >
            <Text style={styles.path} numberOfLines={1} ellipsizeMode="middle">
              {displayLabel}
            </Text>
          </Pressable>
        ) : (
          <Text selectable style={styles.plainPath} numberOfLines={1} ellipsizeMode="middle">
            {displayLabel}
          </Text>
        )}
        <View style={styles.spacer} />
        <View style={styles.chips}>
          {chips.map((chip) => (
            <Text key={chip} style={styles.chip}>
              {chip}
            </Text>
          ))}
        </View>
        {file?.uri ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown ? "收起图片" : "展开图片"}
            onPress={() => setShown((previous) => !previous)}
            style={styles.eye}
          >
            <Glyph name={shown ? "Eye" : "EyeOff"} size={11} color={tokens.foregroundMuted} />
            {compact ? null : <Text style={styles.eyeLabel}>{shown ? "收起" : "展开"}</Text>}
          </Pressable>
        ) : null}
      </View>

      {file === null ? (
        <Text style={styles.message}>正在读取图片…</Text>
      ) : file.uri === null ? (
        <Text style={styles.message}>{file.error ?? "无法读取图片。"}</Text>
      ) : shown ? (
        <View style={styles.canvas}>
          <View style={styles.frame}>
            <Markdown>{markdownImage(file.uri, displayLabel)}</Markdown>
          </View>
        </View>
      ) : null}
    </View>
  );
}
