import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Menu, showActionSheet, type MenuItem } from '@/components/Menu';
import { Symbol } from '@/components/Symbol';
import { toast } from '@/components/Toast';
import { SWIPE_ACTION_WIDTH, SwipeReveal } from '@/components/SwipeReveal';
import { Backdrop, Glass } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { tap } from '@/lib/haptics';
import { setCachedLyrics } from '@/lib/lyrics';
import { useOffline } from '@/lib/offline';
import { exactPosition, usePlayer } from '@/lib/player';
import { colors, useAccent, withAlpha } from '@/lib/theme';

/** One lyric line; `time` is null until the line gets a timestamp. */
type Line = { key: number; time: number | null; text: string };

/** A lyrics result from LRCLIB (`/api/library/lyrics/{id}/search`). */
type Candidate = { id: number; title: string; artist: string; album: string; duration: number; synced: string | null; plain: string | null };

const STAMP = /\[(\d+):(\d+(?:[.,]\d+)?)\]/g;
const TAG = /^\[[a-z]+:.*\]$/i;

let nextKey = 1;

/** Splits an `.lrc` into tag lines (`[ar:...]`, kept as they are) and lyric lines; plain text becomes untimed lines. */
function parse(content: string): { tags: string[]; lines: Line[] } {
  const tags: string[] = [];
  const lines: Line[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (TAG.test(trimmed)) {
      tags.push(trimmed);
      continue;
    }
    const stamps = [...trimmed.matchAll(STAMP)];
    const text = trimmed.replace(/\[[^\]]*\]/g, '').trim();
    if (!stamps.length) lines.push({ key: nextKey++, time: null, text });
    for (const stamp of stamps) lines.push({ key: nextKey++, time: Number(stamp[1]) * 60 + Number(stamp[2].replace(',', '.')), text });
  }
  // Repeated stamps (`[00:10][01:20]chorus`) become one line each, so keep the song order.
  if (lines.every((line) => line.time !== null)) lines.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  return { tags, lines };
}

function stamp(time: number) {
  const t = Math.max(0, Math.round(time * 100) / 100);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function serializeSynced(tags: string[], lines: Line[]) {
  return [...tags, ...lines.map((line) => `[${stamp(line.time ?? 0)}]${line.text}`)].join('\n') + '\n';
}

function serializePlain(lines: Line[]) {
  return lines.map((line) => line.text).join('\n') + '\n';
}

/**
 * Lyrics editor for a library song (full player menu, accounts allowed to edit lyrics). Lines come from the stored
 * sidecar, the lyrics the server finds, an LRCLIB result picked in Search, or pasted text. While the song plays,
 * the clock (or the big button in timing mode) sets a line to the current moment and selects the next one; the
 * arrows nudge a line by a tenth of a second and the bar on top shifts the whole song. Lines are added from the
 * toolbar or a line's long press and removed by swiping left. Fully timed lyrics save as `.lrc`, untimed ones
 * as plain text (`PUT /api/library/lyrics/{id}`); Delete lyrics removes the sidecar.
 */
export default function LyricsEditor() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>();
  const currentId = usePlayer((s) => s.queue[s.index]?.id);
  const playing = usePlayer((s) => s.playing);
  const position = usePlayer((s) => s.position);
  const [tags, setTags] = useState<string[]>([]);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [stored, setStored] = useState(false);
  const [selected, setSelected] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'search' | 'paste' | null>(null);
  const [timing, setTiming] = useState(false);
  const listRef = useRef<FlatList<Line>>(null);
  const otherSong = currentId !== id;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api<{ exists: boolean; content: string | null }>(`/api/library/lyrics/${id}`);
        let content = res.content ?? '';
        if (!content.trim()) {
          // No sidecar yet: start from the lyrics the server finds (synced or plain).
          const found = await api<{ synced?: string | null; plain?: string | null }>(`/api/jellyfin/track-lyrics/${id}`).catch(() => null);
          content = found?.synced || found?.plain || '';
        }
        if (cancelled) return;
        setStored(res.exists);
        load(content, false);
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError && e.status === 403 ? t('lyricsEditor.notAllowed') : t('lyricsEditor.loadFailed'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  /** Replaces the lines with new text (search result, pasted text, or the stored lyrics). */
  function load(content: string, changed: boolean) {
    const parsed = parse(content);
    setTags(parsed.tags);
    setLines(parsed.lines);
    const firstUntimed = parsed.lines.findIndex((line) => line.time === null);
    setSelected(firstUntimed >= 0 ? firstUntimed : 0);
    if (changed) setDirty(true);
  }

  /** Asks before throwing away lines that are already in the editor. */
  function replaceWith(content: string) {
    if (!lines?.length) return load(content, true);
    Alert.alert(t('lyricsEditor.replaceTitle'), t('lyricsEditor.replaceBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('lyricsEditor.replace'), style: 'destructive', onPress: () => load(content, true) },
    ]);
  }

  const current = useMemo(() => {
    if (!lines || otherSong) return -1;
    let index = -1;
    lines.forEach((line, i) => {
      if (line.time !== null && line.time <= position + 0.2) index = i;
    });
    return index;
  }, [lines, position, otherSong]);

  const update = (next: Line[]) => {
    setLines(next);
    setDirty(true);
  };

  const select = (index: number) => {
    setSelected(index);
    listRef.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
  };

  const setNow = (index: number) => {
    if (!lines || otherSong || index >= lines.length) return;
    const time = Math.round(exactPosition() * 100) / 100;
    update(lines.map((line, i) => (i === index ? { ...line, time } : line)));
    select(Math.min(index + 1, lines.length - 1));
  };

  const nudge = (index: number, delta: number) => {
    if (!lines) return;
    update(lines.map((line, i) => (i === index && line.time !== null ? { ...line, time: Math.max(0, line.time + delta) } : line)));
  };

  const shiftAll = (delta: number) => {
    if (!lines) return;
    update(lines.map((line) => (line.time === null ? line : { ...line, time: Math.max(0, line.time + delta) })));
  };

  /** New empty line next to `index` (below by default); timed now when this song plays, else untimed. */
  const insert = (index: number, above = false) => {
    const base = lines ?? [];
    const at = base.length ? Math.max(0, Math.min(base.length, above ? index : index + 1)) : 0;
    const time = otherSong ? null : Math.round(exactPosition() * 100) / 100;
    const line: Line = { key: nextKey++, time: base.some((l) => l.time !== null) ? time : null, text: '' };
    update([...base.slice(0, at), line, ...base.slice(at)]);
    setSelected(at);
    setTimeout(() => listRef.current?.scrollToIndex({ index: at, viewPosition: 0.4, animated: true }), 50);
  };

  const removeLine = (index: number) => {
    if (!lines) return;
    update(lines.filter((_, i) => i !== index));
    setSelected(Math.max(0, Math.min(selected, lines.length - 2)));
  };

  const lineMenu = (index: number) => {
    const line = lines?.[index];
    if (!line) return;
    setSelected(index);
    const items: MenuItem[] = [
      { id: 'above', title: t('lyricsEditor.insertAbove'), run: () => insert(index, true) },
      { id: 'below', title: t('lyricsEditor.insertBelow'), run: () => insert(index) },
    ];
    if (line.time !== null) items.push({ id: 'untime', title: t('lyricsEditor.clearTime'), run: () => update(lines.map((l, i) => (i === index ? { ...l, time: null } : l))) });
    items.push({ id: 'delete', title: t('lyricsEditor.deleteLine'), destructive: true, run: () => removeLine(index) });
    showActionSheet(items, t('common.cancel'), line.text || t('lyricsEditor.instrumental'));
  };

  const startTiming = () => {
    if (!lines?.length || otherSong) return;
    const firstUntimed = lines.findIndex((line) => line.time === null);
    select(firstUntimed >= 0 ? firstUntimed : 0);
    setTiming(true);
  };

  const close = () => {
    if (!dirty) return router.back();
    Alert.alert(t('lyricsEditor.discardTitle'), t('lyricsEditor.discardBody'), [
      { text: t('lyricsEditor.keepEditing'), style: 'cancel' },
      { text: t('lyricsEditor.discard'), style: 'destructive', onPress: () => router.back() },
    ]);
  };

  const send = async (content: string, synced: boolean) => {
    setSaving(true);
    try {
      await api(`/api/library/lyrics/${id}`, { method: 'PUT', body: { content } });
      setCachedLyrics(id, { found: true, synced: synced ? content : null, plain: synced ? null : content });
      useOffline.getState().updateLyrics(id, synced ? content : null, synced ? null : content);
      toast(t('lyricsEditor.saved'));
      router.back();
    } catch (e) {
      toast(e instanceof ApiError && e.offline ? t('track.playlistOffline') : t('lyricsEditor.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    if (!lines?.length) return;
    const untimed = lines.filter((line) => line.time === null).length;
    if (untimed === lines.length) return send(serializePlain(lines), false);
    if (untimed) {
      // Mixed: time the rest, or keep the words only.
      Alert.alert(t('lyricsEditor.untimedTitle'), t('lyricsEditor.untimedBody', { count: untimed }), [
        { text: t('lyricsEditor.keepEditing'), style: 'cancel' },
        { text: t('lyricsEditor.savePlain'), onPress: () => send(serializePlain(lines), false) },
      ]);
      return;
    }
    send(serializeSynced(tags, [...lines].sort((a, b) => (a.time ?? 0) - (b.time ?? 0))), true);
  };

  const deleteLyrics = () =>
    Alert.alert(t('lyricsEditor.deleteTitle'), t('lyricsEditor.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('lyricsEditor.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await api(`/api/library/lyrics/${id}`, { method: 'DELETE' });
            setCachedLyrics(id, { found: false, synced: null, plain: null });
            useOffline.getState().updateLyrics(id, null, null);
            toast(t('lyricsEditor.deleted'));
            router.back();
          } catch (e) {
            toast(e instanceof ApiError && e.offline ? t('track.playlistOffline') : t('lyricsEditor.saveFailed'));
          }
        },
      },
    ]);

  const moreItems: MenuItem[] = [
    { id: 'add', title: t('lyricsEditor.addLine'), systemImage: 'text.badge.plus', run: () => insert(lines?.length ? selected : 0) },
  ];
  if (lines?.some((line) => line.time !== null)) {
    moreItems.push({ id: 'clear', title: t('lyricsEditor.clearTimes'), systemImage: 'clock.badge.xmark', run: () => update((lines ?? []).map((line) => ({ ...line, time: null }))) });
  }
  if (stored) moreItems.push({ id: 'delete', title: t('lyricsEditor.deleteLyrics'), systemImage: 'trash', destructive: true, group: 1, run: deleteLyrics });

  return (
    <View style={{ flex: 1 }}>
      <Backdrop />
      <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1 }}>
        <View style={styles.header}>
          <CircleButton symbol="xmark" fallback="close" label={t('common.cancel')} onPress={close} />
          <View style={{ flex: 1, alignItems: 'center', minWidth: 0 }}>
            <Text style={styles.title}>{t('lyricsEditor.title')}</Text>
            {title ? (
              <Text style={styles.subtitle} numberOfLines={1}>
                {title}
              </Text>
            ) : null}
          </View>
          {saving ? (
            <View style={styles.circle}>
              <ActivityIndicator color={accent} />
            </View>
          ) : (
            <CircleButton
              symbol="checkmark"
              fallback="checkmark"
              label={t('lyricsEditor.save')}
              filled={!!lines?.length && dirty}
              disabled={!lines?.length || !dirty}
              onPress={save}
            />
          )}
        </View>

        <View style={styles.toolbar}>
          <ToolButton symbol="magnifyingglass" fallback="search" label={t('lyricsEditor.search')} onPress={() => setPanel('search')} />
          <ToolButton symbol="doc.on.clipboard" fallback="clipboard-outline" label={t('lyricsEditor.paste')} onPress={() => setPanel('paste')} />
          <ToolButton
            symbol="metronome"
            fallback="timer-outline"
            label={t('lyricsEditor.timing')}
            disabled={otherSong || !lines?.length}
            active={timing}
            onPress={() => (timing ? setTiming(false) : startTiming())}
          />
          <Menu items={moreItems} cancelLabel={t('common.cancel')} accessibilityLabel={t('common.more')} style={styles.toolMenu}>
            <Glass style={styles.tool}>
              <Symbol name="ellipsis" fallback="ellipsis-horizontal" size={17} color={colors.text} />
            </Glass>
          </Menu>
        </View>

        {otherSong ? (
          <Text style={styles.warning}>{t('lyricsEditor.otherSong')}</Text>
        ) : (
          <Text style={styles.hint}>{t(timing ? 'lyricsEditor.timingHint' : 'lyricsEditor.hint')}</Text>
        )}

        <Glass style={styles.transport}>
          <Pressable
            disabled={otherSong}
            onPress={() => {
              tap();
              usePlayer.getState().toggle();
            }}
            style={[styles.play, { backgroundColor: accent }, otherSong && { opacity: 0.4 }]}
            accessibilityLabel={playing ? t('player.pause') : t('player.play')}
          >
            <Symbol name={playing ? 'pause.fill' : 'play.fill'} fallback={playing ? 'pause' : 'play'} size={18} color="#fff" />
          </Pressable>
          <Text style={styles.clock}>{stamp(otherSong ? 0 : position)}</Text>
          <View style={{ flex: 1 }} />
          <Text style={styles.shiftLabel}>{t('lyricsEditor.wholeSong')}</Text>
          <SmallButton label="-0.5" onPress={() => shiftAll(-0.5)} />
          <SmallButton label="+0.5" onPress={() => shiftAll(0.5)} />
        </Glass>

        {error ? (
          <Text style={[styles.warning, { marginTop: 24 }]}>{error}</Text>
        ) : !lines ? (
          <ActivityIndicator style={{ marginTop: 32 }} color={colors.textSecondary} />
        ) : !lines.length ? (
          <View style={styles.emptyBox}>
            <Text style={styles.hint}>{t('lyricsEditor.empty')}</Text>
            <Pressable onPress={() => setPanel('search')} style={[styles.emptyButton, { backgroundColor: accent }]}>
              <Text style={styles.emptyButtonText}>{t('lyricsEditor.search')}</Text>
            </Pressable>
          </View>
        ) : (
          <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} keyboardVerticalOffset={40}>
            <FlatList
              ref={listRef}
              data={lines}
              keyExtractor={(line) => String(line.key)}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              onScrollToIndexFailed={() => undefined}
              contentContainerStyle={{ paddingBottom: timing ? 180 : 120 }}
              renderItem={({ item, index }) => {
                const active = index === selected;
                return (
                  <ReanimatedSwipeable
                    friction={1.6}
                    rightThreshold={SWIPE_ACTION_WIDTH / 2}
                    overshootRight={false}
                    hitSlop={{ left: -24 }}
                    containerStyle={[
                      styles.rowShell,
                      index === 0 && styles.rowFirst,
                      index === lines.length - 1 && styles.rowLast,
                    ]}
                    renderRightActions={(_, translation, row) => (
                      <SwipeReveal translation={translation} side="right" color={colors.danger}>
                        <Pressable
                          onPress={() => {
                            row.close();
                            removeLine(index);
                          }}
                          style={styles.deleteAction}
                          accessibilityLabel={t('lyricsEditor.deleteLine')}
                        >
                          <Symbol name="trash.fill" fallback="trash" size={18} color="#fff" />
                          <Text style={styles.deleteText}>{t('lyricsEditor.delete')}</Text>
                        </Pressable>
                      </SwipeReveal>
                    )}
                  >
                    <Pressable
                      onPress={() => setSelected(index)}
                      onLongPress={() => lineMenu(index)}
                      style={[styles.line, index > 0 && styles.lineBorder, active && { backgroundColor: withAlpha(accent, 0.16) }]}
                    >
                      <Pressable
                        disabled={item.time === null || otherSong}
                        onPress={() => item.time !== null && usePlayer.getState().seek(item.time)}
                        hitSlop={6}
                        style={styles.timeBox}
                      >
                        <Text style={[styles.time, index === current && { color: accent }, item.time === null && { color: colors.warning }]}>
                          {item.time === null ? '--:--.--' : stamp(item.time)}
                        </Text>
                      </Pressable>
                      <TextInput
                        value={item.text}
                        onChangeText={(text) => update(lines.map((line, i) => (i === index ? { ...line, text } : line)))}
                        onFocus={() => setSelected(index)}
                        placeholder={t('lyricsEditor.instrumental')}
                        placeholderTextColor={colors.textTertiary}
                        style={[styles.text, (index === current || active) && { color: colors.text }]}
                        multiline
                        scrollEnabled={false}
                        blurOnSubmit
                      />
                      {active ? (
                        <View style={styles.lineControls}>
                          <IconButton symbol="minus" fallback="remove" label="-0.1" onPress={() => nudge(index, -0.1)} />
                          <IconButton symbol="plus" fallback="add" label="+0.1" onPress={() => nudge(index, 0.1)} />
                          <IconButton
                            symbol="clock"
                            fallback="time-outline"
                            label={t('lyricsEditor.setNow')}
                            color={otherSong ? colors.textTertiary : accent}
                            onPress={() => setNow(index)}
                          />
                        </View>
                      ) : null}
                    </Pressable>
                  </ReanimatedSwipeable>
                );
              }}
            />
          </KeyboardAvoidingView>
        )}

        {timing && lines?.length ? (
          <View style={styles.timingBar}>
            <Pressable
              onPress={() => {
                // Step back: the previous line is timed again on the next tap.
                const back = Math.max(0, selected - 1);
                update(lines.map((line, i) => (i === back ? { ...line, time: null } : line)));
                select(back);
              }}
              style={styles.timingSide}
              accessibilityLabel={t('lyricsEditor.timingBack')}
            >
              <Symbol name="arrow.uturn.backward" fallback="arrow-undo" size={20} color={colors.text} />
            </Pressable>
            <Pressable
              disabled={otherSong}
              onPress={() => {
                tap();
                setNow(selected);
                if (selected >= lines.length - 1) setTiming(false);
              }}
              style={({ pressed }) => [styles.timingTap, { backgroundColor: accent }, pressed && { opacity: 0.8 }]}
            >
              <Text style={styles.timingTapText} numberOfLines={1}>
                {lines[selected]?.text || t('lyricsEditor.instrumental')}
              </Text>
              <Text style={styles.timingTapHint}>{t('lyricsEditor.timingTap')}</Text>
            </Pressable>
            <Pressable onPress={() => setTiming(false)} style={styles.timingSide} accessibilityLabel={t('lyricsEditor.timingDone')}>
              <Symbol name="checkmark" fallback="checkmark" size={20} color={colors.text} />
            </Pressable>
          </View>
        ) : null}

        {panel === 'search' ? (
          <SearchPanel
            id={id}
            onClose={() => setPanel(null)}
            onPick={(content) => {
              setPanel(null);
              replaceWith(content);
            }}
          />
        ) : null}
        {panel === 'paste' ? (
          <PastePanel
            onClose={() => setPanel(null)}
            onUse={(content) => {
              setPanel(null);
              replaceWith(content);
            }}
          />
        ) : null}
      </SafeAreaView>
    </View>
  );
}

/** LRCLIB results for this song (or a typed search), synced first and closest in length; tap one to load it. */
function SearchPanel({ id, onClose, onPick }: { id: string; onClose: () => void; onPick: (content: string) => void }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const duration = usePlayer((s) => s.queue.find((item) => item.id === id)?.duration ?? 0);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [failed, setFailed] = useState(false);

  const fetchResults = (q: string) =>
    api<{ results: Candidate[] }>(`/api/library/lyrics/${id}/search`, { query: { q: q.trim() || undefined }, timeoutMs: 20000 }).then(
      (res) => ({ results: res.results, failed: false }),
      () => ({ results: [] as Candidate[], failed: true }),
    );

  const run = async (q: string) => {
    setResults(null);
    const found = await fetchResults(q);
    setFailed(found.failed);
    setResults(found.results);
  };

  // First search: the song's own title and artist.
  useEffect(() => {
    let cancelled = false;
    fetchResults('').then((found) => {
      if (cancelled) return;
      setFailed(found.failed);
      setResults(found.results);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    <View style={[StyleSheet.absoluteFill, styles.panel]}>
      <Backdrop />
      <View style={styles.header}>
        <CircleButton symbol="xmark" fallback="close" label={t('common.cancel')} onPress={onClose} />
        <Text style={[styles.title, { flex: 1, textAlign: 'center' }]}>{t('lyricsEditor.searchTitle')}</Text>
        <View style={{ width: 40 }} />
      </View>
      <TextInput
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => run(query)}
        returnKeyType="search"
        placeholder={t('lyricsEditor.searchPlaceholder')}
        placeholderTextColor={colors.textTertiary}
        autoCorrect={false}
        style={styles.searchInput}
      />
      {results === null ? (
        <ActivityIndicator style={{ marginTop: 32 }} color={colors.textSecondary} />
      ) : !results.length ? (
        <Text style={[styles.hint, { marginTop: 16 }]}>{t(failed ? 'lyricsEditor.searchFailed' : 'lyricsEditor.noResults')}</Text>
      ) : (
        <FlatList
          data={results}
          keyExtractor={(item) => String(item.id)}
          keyboardDismissMode="on-drag"
          style={styles.resultsList}
          contentContainerStyle={{ paddingBottom: 40 }}
          renderItem={({ item, index }) => {
            const gap = duration && item.duration ? Math.round(item.duration - duration) : null;
            const preview = (item.synced ?? item.plain ?? '')
              .split('\n')
              .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
              .filter(Boolean)
              .slice(0, 2)
              .join(' / ');
            return (
              <Pressable
                onPress={() => onPick(item.synced ?? item.plain ?? '')}
                style={({ pressed }) => [
                  styles.result,
                  index > 0 && styles.resultBorder,
                  index === 0 && styles.rowFirst,
                  index === results.length - 1 && styles.rowLast,
                  pressed && { backgroundColor: 'rgba(255,255,255,0.08)' },
                ]}
              >
                <View style={styles.resultTop}>
                  <Text style={styles.resultTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={[styles.badge, { color: item.synced ? accent : colors.textSecondary, borderColor: item.synced ? accent : colors.textTertiary }]}>
                    {t(item.synced ? 'lyricsEditor.synced' : 'lyricsEditor.plain')}
                  </Text>
                </View>
                <Text style={styles.resultMeta} numberOfLines={1}>
                  {[item.artist, item.album].filter(Boolean).join(' · ')}
                  {item.duration ? ` · ${formatTime(item.duration)}` : ''}
                  {gap !== null ? ` (${gap === 0 ? t('lyricsEditor.sameLength') : `${gap > 0 ? '+' : ''}${gap} s`})` : ''}
                </Text>
                {preview ? (
                  <Text style={styles.resultPreview} numberOfLines={2}>
                    {preview}
                  </Text>
                ) : null}
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

/** Pasted lyrics: an `.lrc` keeps its times, plain text becomes untimed lines for timing mode. */
function PastePanel({ onClose, onUse }: { onClose: () => void; onUse: (content: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  return (
    <View style={[StyleSheet.absoluteFill, styles.panel]}>
      <Backdrop />
      <View style={styles.header}>
        <CircleButton symbol="xmark" fallback="close" label={t('common.cancel')} onPress={onClose} />
        <Text style={[styles.title, { flex: 1, textAlign: 'center' }]}>{t('lyricsEditor.pasteTitle')}</Text>
        <CircleButton symbol="checkmark" fallback="checkmark" label={t('lyricsEditor.use')} filled={!!text.trim()} disabled={!text.trim()} onPress={() => onUse(text)} />
      </View>
      <Text style={styles.hint}>{t('lyricsEditor.pasteHint')}</Text>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} keyboardVerticalOffset={40}>
        <TextInput
          value={text}
          onChangeText={setText}
          multiline
          autoFocus
          autoCorrect={false}
          placeholder={t('lyricsEditor.pastePlaceholder')}
          placeholderTextColor={colors.textTertiary}
          style={styles.pasteInput}
          textAlignVertical="top"
        />
      </KeyboardAvoidingView>
    </View>
  );
}

function ToolButton({
  symbol,
  fallback,
  label,
  onPress,
  disabled,
  active,
}: {
  symbol: React.ComponentProps<typeof Symbol>['name'];
  fallback: React.ComponentProps<typeof Symbol>['fallback'];
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  const { accent } = useAccent();
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [{ flex: 1 }, disabled && { opacity: 0.4 }, pressed && { opacity: 0.6 }]}>
      <Glass style={[styles.toolWide, active && { borderColor: accent, backgroundColor: withAlpha(accent, 0.2) }]}>
        <Symbol name={symbol} fallback={fallback} size={15} color={active ? accent : colors.text} />
        <Text style={[styles.toolText, active && { color: accent }]} numberOfLines={1}>
          {label}
        </Text>
      </Glass>
    </Pressable>
  );
}

/** Round glass button of the header (close, save), like iOS 26 sheets. */
function CircleButton({
  symbol,
  fallback,
  label,
  onPress,
  disabled,
  filled,
}: {
  symbol: React.ComponentProps<typeof Symbol>['name'];
  fallback: React.ComponentProps<typeof Symbol>['fallback'];
  label: string;
  onPress: () => void;
  disabled?: boolean;
  filled?: boolean;
}) {
  const { accent } = useAccent();
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={6} accessibilityRole="button" accessibilityLabel={label}>
      {filled ? (
        <View style={[styles.circle, { backgroundColor: accent }]}>
          <Symbol name={symbol} fallback={fallback} size={17} color="#fff" />
        </View>
      ) : (
        <Glass style={[styles.circle, disabled && { opacity: 0.45 }]}>
          <Symbol name={symbol} fallback={fallback} size={17} color={colors.text} />
        </Glass>
      )}
    </Pressable>
  );
}

function SmallButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.small, pressed && { opacity: 0.6 }]}>
      <Text style={styles.smallText}>{label}</Text>
    </Pressable>
  );
}

function IconButton({
  symbol,
  fallback,
  label,
  color = colors.textSecondary,
  onPress,
}: {
  symbol: 'minus' | 'plus' | 'clock';
  fallback: 'remove' | 'add' | 'time-outline';
  label: string;
  color?: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.icon, pressed && { opacity: 0.5 }]}>
      <Symbol name={symbol} fallback={fallback} size={18} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10 },
  circle: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  title: { color: colors.text, fontSize: 17, fontWeight: '700' },
  subtitle: { color: colors.textSecondary, fontSize: 13, marginTop: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingBottom: 4 },
  toolWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  toolMenu: { width: 36, height: 36 },
  tool: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
  toolText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  hint: { color: colors.textSecondary, fontSize: 13, lineHeight: 18, paddingHorizontal: 20, paddingVertical: 6 },
  warning: { color: colors.warning, fontSize: 13, lineHeight: 18, paddingHorizontal: 20, paddingVertical: 6 },
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 12,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 28,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  play: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  clock: { color: colors.text, fontSize: 17, fontVariant: ['tabular-nums'], fontWeight: '600' },
  shiftLabel: { color: colors.textSecondary, fontSize: 13 },
  small: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.1)' },
  smallText: { color: colors.text, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  // Inset grouped list, like iOS Settings: one rounded group, hairlines between lines.
  rowShell: { marginHorizontal: 16, backgroundColor: 'rgba(255,255,255,0.06)', overflow: 'hidden' },
  rowFirst: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  rowLast: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingLeft: 14, paddingRight: 10, paddingVertical: 10, columnGap: 12 },
  lineBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  timeBox: { width: 70 },
  time: { color: colors.textSecondary, fontSize: 13, fontVariant: ['tabular-nums'], fontWeight: '600' },
  text: { flex: 1, color: colors.textSecondary, fontSize: 16, fontWeight: '500', paddingVertical: 2 },
  lineControls: { flexBasis: '100%', flexDirection: 'row', justifyContent: 'flex-end', gap: 6, marginTop: 8 },
  icon: { width: 36, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.1)' },
  deleteAction: { flex: 1, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', gap: 3 },
  deleteText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  emptyBox: { alignItems: 'center', gap: 12, marginTop: 24 },
  emptyButton: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20 },
  emptyButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  timingBar: { position: 'absolute', left: 16, right: 16, bottom: 24, flexDirection: 'row', alignItems: 'center', gap: 10 },
  timingSide: { width: 56, height: 64, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(36,36,46,0.92)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline },
  timingTap: { flex: 1, height: 64, borderRadius: 22, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  timingTapText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  timingTapHint: { color: '#fff', fontSize: 12, opacity: 0.8, marginTop: 2 },
  panel: { zIndex: 10 },
  searchInput: {
    marginHorizontal: 16,
    marginVertical: 8,
    paddingHorizontal: 14,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.08)',
    color: colors.text,
    fontSize: 16,
  },
  resultsList: { flex: 1 },
  result: { marginHorizontal: 16, paddingHorizontal: 14, paddingVertical: 11, gap: 3, backgroundColor: 'rgba(255,255,255,0.06)' },
  resultBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  resultTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  resultTitle: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '600' },
  resultMeta: { color: colors.textSecondary, fontSize: 13 },
  resultPreview: { color: colors.textTertiary, fontSize: 13, fontStyle: 'italic' },
  badge: { fontSize: 11, fontWeight: '700', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  pasteInput: {
    flex: 1,
    margin: 16,
    padding: 14,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.06)',
    color: colors.text,
    fontSize: 16,
    lineHeight: 22,
  },
});
