import Slider from '@react-native-community/slider';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Symbol } from '@/components/Symbol';
import { toast } from '@/components/Toast';
import { AccentButton, Backdrop, Glass, Loading } from '@/components/ui';
import { absoluteUrl, api, ApiError, authHeaders } from '@/lib/api';
import { followReplacement, useDownloadQueue } from '@/lib/downloadQueue';
import { formatTime } from '@/lib/format';
import { streamPath } from '@/lib/offline';
import { pauseForPreview } from '@/lib/player';
import { invalidateStream, withStreamRevision } from '@/lib/streamCache';
import { colors, useAccent } from '@/lib/theme';

type Wave = { path: string; peaks: number[]; duration: number; catalog_duration: number | null };

export default function AudioEditor() {
  const { id, title } = useLocalSearchParams<{ id: string; title: string }>();
  const { t } = useTranslation();
  const { accent } = useAccent();
  const [wave, setWave] = useState<Wave | null>(null);
  const [error, setError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'trim' | 'replace' | null>(null);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const link = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidShow', () => {
      if (link.current?.isFocused()) scroll.current?.scrollToEnd({ animated: true });
    });
    return () => listener.remove();
  }, []);
  const mounted = useRef(true);
  const path = `/api/library/edit/${id}`;
  useEffect(() => {
    mounted.current = true;
    api<Wave>(path, { timeoutMs: 140000 }).then(setWave).catch(() => setError(true));
    return () => { mounted.current = false; };
  }, [path]);

  const save = async (range?: { start: number; end: number }) => {
    setBusy(range ? 'trim' : 'replace');
    setActionError(null);
    try {
      if (range) {
        await api(path + '/trim', { method: 'POST', body: range, timeoutMs: 320000 });
        invalidateStream(id);
        toast(t('audioEdit.saved'));
      } else {
        const job = await api<{ job_id: string }>('/api/library/replace/youtube', {
          method: 'POST', body: { item_id: id, url: url.trim() },
        });
        void followReplacement(id, job.job_id);
        void useDownloadQueue.getState().refresh();
        toast(t('audioEdit.queued'));
      }
      if (mounted.current) router.back();
    } catch (e) {
      const detail = e instanceof ApiError ? e.detail : '';
      const message = t(
        detail === 'not_youtube_link'
          ? 'youtube.notLink'
          : !range && e instanceof ApiError && e.status === 404 && detail !== 'item_not_found' && detail !== 'file_not_found'
            ? 'audioEdit.serverTooOld'
            : e instanceof ApiError && e.status === 404
              ? 'audioEdit.unavailable'
              : e instanceof ApiError && e.offline
                ? 'track.playlistOffline'
                : 'common.unknownError',
      );
      if (mounted.current) {
        setActionError(message);
        setBusy(null);
        Alert.alert(t(range ? 'audioEdit.trim' : 'audioEdit.replace'), message);
      }
    }
  };

  const confirm = (range?: { start: number; end: number }) => {
    const action = t(range ? 'audioEdit.trim' : 'audioEdit.replace');
    const detail = range ? `${stamp(range.start)} – ${stamp(range.end)}` : url.trim();
    Alert.alert(action, [title, detail, t('audioEdit.warning')].join('\n\n'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: action, style: 'destructive', onPress: () => void save(range) },
    ]);
  };

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Backdrop />
        <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="none" contentContainerStyle={styles.scroll}>
          <View style={styles.row}>
            <Text style={styles.title}>{t('audioEdit.title')}</Text>
            <Pressable hitSlop={12} disabled={busy !== null} onPress={() => router.back()}><Text style={{ color: accent }}>{t('common.cancel')}</Text></Pressable>
          </View>
          <Text style={styles.note}>{title}</Text>
          {wave ? <Trimmer wave={wave} id={id} busy={busy} confirm={confirm} /> :
            error ? <Text style={styles.note}>{t('audioEdit.unavailable')}</Text> : <Loading />}
          <Glass style={styles.card}>
            <Text style={styles.heading}>{t('audioEdit.replace')}</Text>
            <Text style={styles.note}>{t('audioEdit.hint')}</Text>
            <TextInput ref={link} returnKeyType="done" onSubmitEditing={Keyboard.dismiss}
              onFocus={() => scroll.current?.scrollToEnd({ animated: true })} value={url}
              onChangeText={(value) => { setUrl(value); setActionError(null); }} editable={busy === null} placeholder="https://youtu.be/..."
              placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={styles.input} />
            {actionError ? <Text style={styles.error}>{actionError}</Text> : null}
            <AccentButton variant="glass" disabled={!url.trim() || busy !== null} loading={busy === 'replace'} label={t('audioEdit.replace')} onPress={() => confirm()} />
          </Glass>
        </ScrollView>
    </SafeAreaView>
  );
}

function stamp(seconds: number) {
  const ticks = Math.round(seconds * 10);
  return `${formatTime(Math.floor(ticks / 10))}.${ticks % 10}`;
}

function Trimmer({ wave, id, busy, confirm }: {
  wave: Wave; id: string; busy: 'trim' | 'replace' | null; confirm: (range: { start: number; end: number }) => void;
}) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const { duration, peaks } = wave;
  const isBusy = busy !== null;
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(duration);
  const player = useAudioPlayer({ uri: absoluteUrl(withStreamRevision(streamPath({ id, path: wave.path }), id)), headers: authHeaders() }, { updateInterval: 80 });
  const status = useAudioPlayerStatus(player);
  const generation = useRef(0);
  const [drag, setDrag] = useState<number | null>(null);
  const resume = useRef(false);
  const position = Math.min(end, Math.max(start, drag ?? status.currentTime));
  const playFrom = position >= end - 0.08 ? start : position;
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    if (status.playing && (isBusy || status.currentTime >= end)) player.pause();
  }, [isBusy, end, player, status.currentTime, status.playing]);

  const stop = () => { generation.current++; player.pause(); };
  const preview = async (from: number, play = true) => {
    stop();
    const seq = generation.current;
    try {
      await player.seekTo(from, 0, 0);
      if (generation.current !== seq || !play) return;
      pauseForPreview();
      player.play();
    } catch { Alert.alert(t('audioEdit.title'), t('common.unknownError')); }
  };
  if (duration <= 5) return <Text style={styles.note}>{t('audioEdit.short')}</Text>;
  return (
    <Glass style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.heading}>{t('audioEdit.selection')}</Text>
        <Text style={styles.time}>{stamp(end - start)}</Text>
      </View>
      <View style={styles.wave}>
        {Array.from({ length: 96 }, (_, i) => {
          const time = (i + 0.5) * duration / 96;
          const peak = Math.max(0, ...peaks.slice(Math.floor(i * peaks.length / 96), Math.ceil((i + 1) * peaks.length / 96)));
          return <View key={i} style={{ flex: 1, height: 3 + peak * 80, backgroundColor: time >= start && time <= end ? accent : colors.textSecondary }} />;
        })}
        <View style={[styles.cursor, { left: `${100 * position / duration}%` }]} />
        <Slider style={StyleSheet.absoluteFill} accessibilityLabel={t('audioEdit.position')}
          disabled={!status.isLoaded || isBusy} minimumValue={0} maximumValue={duration} value={position}
          lowerLimit={start} upperLimit={end} minimumTrackTintColor="transparent" maximumTrackTintColor="transparent"
          thumbTintColor={colors.text} tapToSeek
          onSlidingStart={() => { resume.current = status.playing; stop(); }}
          onValueChange={setDrag} onSlidingComplete={(value) => {
            setDrag(null);
            void preview(Math.min(end, Math.max(start, value)), resume.current);
          }} />
      </View>
      <View style={styles.row}>
        <Text style={styles.time}>{stamp(position)}</Text>
        <Text style={styles.time}>−{stamp(end - position)}</Text>
      </View>
      {!!wave.catalog_duration && <Text style={styles.note}>{t('audioEdit.catalog', { time: formatTime(wave.catalog_duration) })}</Text>}
      {(['start', 'end'] as const).map((edge) => {
        const first = edge === 'start';
        const value = first ? start : end;
        const change = (v: number) => first ? setStart(Math.max(0, Math.min(end - 5, v))) : setEnd(Math.min(duration, Math.max(start + 5, v)));
        return (
          <View key={edge}>
            <View style={styles.row}>
              <Text style={styles.note}>{t(`audioEdit.${edge}`)}</Text>
              <Pressable hitSlop={8} onPress={() => { stop(); change(value - 0.1); }}><Text style={{ color: accent }}>−0.1</Text></Pressable>
              <Text style={styles.time}>{stamp(value)}</Text>
              <Pressable hitSlop={8} onPress={() => { stop(); change(value + 0.1); }}><Text style={{ color: accent }}>+0.1</Text></Pressable>
            </View>
            <Slider accessibilityLabel={t(`audioEdit.${edge}`)} minimumValue={0} maximumValue={duration} value={value}
              lowerLimit={first ? 0 : start + 5} upperLimit={first ? end - 5 : duration} minimumTrackTintColor={accent}
              onSlidingStart={stop} onValueChange={change} />
          </View>
        );
      })}
      <View style={styles.controls}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('audioEdit.trim')}
          disabled={isBusy || (start === 0 && end === duration)}
          style={({ pressed }) => [styles.control, { opacity: isBusy || (start === 0 && end === duration) ? 0.35 : pressed ? 0.6 : 1 }]}
          onPress={() => { stop(); confirm({ start, end }); }}>
          {busy === 'trim' ? <ActivityIndicator color={accent} /> : <Symbol name="checkmark" fallback="checkmark" size={24} color={accent} />}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t(status.playing ? 'player.pause' : 'audioEdit.preview')}
          disabled={!status.isLoaded || isBusy} style={[styles.control, styles.play, { backgroundColor: accent }]}
          onPress={() => status.playing ? stop() : void preview(playFrom)}>
          <Symbol name={status.playing ? 'pause.fill' : 'play.fill'} fallback={status.playing ? 'pause' : 'play'} size={25} color={colors.text} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t('audioEdit.last')}
          disabled={!status.isLoaded || isBusy} style={styles.control} onPress={() => void preview(Math.max(start, end - 5))}>
          <Symbol name="gobackward.5" fallback="play-skip-forward" size={25} color={colors.text} />
        </Pressable>
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 18, gap: 16, paddingBottom: 52 },
  card: { padding: 16, gap: 16 },
  title: { color: colors.text, fontSize: 22, fontWeight: '700' },
  heading: { color: colors.text, fontSize: 17, fontWeight: '600' },
  time: { color: colors.text, fontVariant: ['tabular-nums'] },
  note: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 30 },
  control: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.glassBorder, alignItems: 'center', justifyContent: 'center' },
  play: { width: 58, height: 58, borderRadius: 29 },
  wave: { flexDirection: 'row', alignItems: 'center', height: 88, gap: 1 },
  cursor: { position: 'absolute', width: 2, height: 88, backgroundColor: colors.text },
  input: { padding: 12, borderRadius: 12, color: colors.text, backgroundColor: colors.glassFill },
});
