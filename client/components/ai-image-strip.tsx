import React, { useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { type ImageFile, useImageFile } from "../image-file";
import { markdownImage } from "../markdown-image-source";
import { Glyph } from "./glyph";
import { formatImageLabel } from "./image-preview";
import { resolveImageSource } from "./markdown/markdown-image";
import { unselectable } from "./selection";
import { radius, type ExtendedThemeTokens } from "./theme-tokens";
import type { AssistantImageRef } from "./turn-process";

const THUMB_HEIGHT = 136;
const MIN_THUMB_WIDTH = 84;
const MAX_THUMB_WIDTH = 240;
const FALLBACK_THUMB_WIDTH = 180;

function useRemoteImage(uri: string | null): ImageFile | null {
  const [file, setFile] = useState<ImageFile | null>(null);
  useEffect(() => {
    if (uri === null) {
      setFile(null);
      return;
    }
    let cancelled = false;
    setFile({ uri, width: null, height: null, bytes: null, error: null });
    Image.getSize(
      uri,
      (width, height) => {
        if (!cancelled) setFile({ uri, width, height, bytes: null, error: null });
      },
      (error: unknown) => {
        if (cancelled) return;
        setFile({
          uri: null,
          width: null,
          height: null,
          bytes: null,
          error: error instanceof Error ? error.message : "无法加载图片。",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [uri]);
  return uri === null ? null : file;
}

function resolveDisplayName(img: AssistantImageRef): string | null {
  const source = resolveImageSource(img.src);
  const generic = img.alt.trim() === "" || img.alt.trim().toLowerCase() === "image";
  const raw =
    source.kind === "file"
      ? generic
        ? source.path
        : img.alt
      : generic
        ? ""
        : img.alt;
  if (!raw) return null;
  const formatted = formatImageLabel(raw);
  return formatted === "图片" ? null : formatted;
}

function computeThumbWidth(width: number | null | undefined, height: number | null | undefined): number {
  if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
    const scale = Math.min(1, THUMB_HEIGHT / height, MAX_THUMB_WIDTH / width);
    return Math.max(MIN_THUMB_WIDTH, Math.round(width * scale));
  }
  return FALLBACK_THUMB_WIDTH;
}

function AiImageTile({
  image,
  cwd,
  tokens,
  showCaption,
}: {
  image: AssistantImageRef;
  cwd: string | null;
  tokens: ExtendedThemeTokens;
  showCaption: boolean;
}) {
  const source = useMemo(() => resolveImageSource(image.src), [image.src]);
  const localFile = useImageFile(source.kind === "file" ? source.path : undefined, cwd);
  const remoteFile = useRemoteImage(source.kind === "remote" ? source.uri : null);
  const file =
    source.kind === "file"
      ? localFile
      : source.kind === "remote"
        ? remoteFile
        : { uri: null, width: null, height: null, bytes: null, error: "无图片地址" };

  const caption = useMemo(() => resolveDisplayName(image), [image]);
  const thumbWidth = computeThumbWidth(file?.width, file?.height);
  const alt = caption ?? "图片";

  return (
    <View style={{ width: thumbWidth, alignItems: "center", gap: 4 }}>
      <View
        style={[
          styles.tileFrame,
          {
            width: thumbWidth,
            height: THUMB_HEIGHT,
            borderColor: tokens.borderSubtle,
            backgroundColor: tokens.surface0,
          },
        ]}
      >
        {file === null ? (
          <Text
            style={{
              fontFamily: tokens.fontUi,
              fontSize: tokens.fs(11),
              color: tokens.foregroundMuted,
            }}
          >
            读取中…
          </Text>
        ) : file.uri === null ? (
          <Text
            numberOfLines={2}
            style={{
              fontFamily: tokens.fontUi,
              fontSize: tokens.fs(11),
              color: tokens.foregroundMuted,
              paddingHorizontal: 8,
              textAlign: "center",
            }}
          >
            {file.error ?? "无法读取图片"}
          </Text>
        ) : (
          <View style={{ width: thumbWidth, alignItems: "center", justifyContent: "center" }}>
            <Markdown>{markdownImage(file.uri, alt)}</Markdown>
          </View>
        )}
      </View>
      {showCaption && caption ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={{
            width: thumbWidth,
            fontFamily: tokens.fontUi,
            fontSize: tokens.fs(10.5),
            color: tokens.foregroundMuted,
            textAlign: "center",
          }}
        >
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

export interface AiImageStripProps {
  images: AssistantImageRef[];
  tokens: ExtendedThemeTokens;
  cwd: string | null;
}

/**
 * Compact horizontal filmstrip for consecutive image-only assistant messages
 * (typically screenshots or images viewed by the model). Keeps height tight
 * while preserving click-to-zoom through Paseo's native image viewer.
 */
export function AiImageStrip({ images, tokens, cwd }: AiImageStripProps) {
  const [shown, setShown] = useState(true);

  const singleCaption = useMemo(
    () => (images.length === 1 && images[0] ? resolveDisplayName(images[0]) : null),
    [images],
  );
  const title =
    images.length > 1
      ? `AI 查看了 ${images.length} 张图片`
      : singleCaption
        ? `AI 查看了图片 · ${singleCaption}`
        : "AI 查看了图片";

  return (
    <View
      style={[
        styles.container,
        {
          borderColor: tokens.borderSubtle,
          backgroundColor: tokens.surface1,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          shown
            ? { borderBottomWidth: 1, borderBottomColor: tokens.borderSubtle }
            : null,
        ]}
      >
        <Glyph name="Eye" size={13} color={tokens.accent} />
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[
            styles.title,
            {
              fontFamily: tokens.fontUi,
              fontSize: tokens.fs(12),
              color: tokens.foregroundMuted,
            },
          ]}
        >
          {title}
        </Text>
        <View style={styles.spacer} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown ? "收起图片" : "展开图片"}
          onPress={() => setShown((prev) => !prev)}
          style={[styles.toggle, { backgroundColor: tokens.surface2 }]}
        >
          <Text
            style={{
              fontFamily: tokens.fontUi,
              fontSize: tokens.fs(10.5),
              fontWeight: "500",
              color: tokens.foregroundMuted,
              ...unselectable,
            }}
          >
            {shown ? "收起" : "展开"}
          </Text>
        </Pressable>
      </View>

      {shown ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={images.length > 2}
          contentContainerStyle={styles.strip}
        >
          {images.map((image, index) => (
            <AiImageTile
              key={`${image.src}:${index}`}
              image={image}
              cwd={cwd}
              tokens={tokens}
              showCaption={images.length > 1}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderRadius: radius.block,
    borderWidth: 1,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  title: {
    fontWeight: "500",
    flexShrink: 1,
    minWidth: 0,
    ...unselectable,
  },
  spacer: {
    flex: 1,
    minWidth: 12,
  },
  toggle: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.chip,
  },
  strip: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 8,
  },
  tileFrame: {
    borderRadius: 6,
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
});
