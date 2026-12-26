import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View, type TextStyle } from 'react-native';
import MentionText from './MentionText';
import { useThemedStyles } from '../contexts/ThemeContext';
import { useTranslation } from '../contexts/LanguageContext';
import { SPACING, type ThemePalette } from '../constants/theme';

// The text on a home-feed card for a post that has a NAME as well as a caption.
//
// Two post types do: a film, whose name is posts.film_title, and a music video,
// whose name is the track it is a video of. Everything else has a caption and
// nothing more, and keeps the ordinary caption row.
//
// A feed row has room for roughly one of the two. Stacking both pushes the
// like/comment row down on every such post, so the slot ALTERNATES between them
// on a slow crossfade instead.
//
// Weight carries the distinction rather than colour: the title is 700 and the
// description 400, so a glance at any moment says which of the two you are
// reading without needing a label to announce it.
//
// A description too long for the slot gets an "…" button. Pressing it ENDS the
// rotation and shows title and description stacked — the cycling exists only to
// save vertical space, so once the user has asked for that space the reason for
// it is gone, and continuing to hide half the text behind a timer would be
// actively hostile to someone who just said they wanted to read it.

type Props = {
  title?: string | null;
  /** The description — the post's caption. Already translated by the caller. */
  caption?: string | null;
  /** Community hashtags, rendered on their own line under the text. */
  tags?: ReactNode;
  /**
   * False while the card is off-screen. The rotation is a visual effect with
   * nobody watching it at that point, and a feed holds many cards.
   */
  active?: boolean;
  /** Font weights, so a caller (the Explore hero) can run heavier text than the feed default. */
  titleWeight?: TextStyle['fontWeight'];
  descWeight?: TextStyle['fontWeight'];
  /**
   * Explore-hero styling: the "…" expand control gets balanced vertical spacing so
   * it sits cleanly under the description, instead of the feed's tight -8 pull-up
   * that read as awkward on the larger hero.
   */
  hero?: boolean;
};

const COLLAPSED_LINES = 2;
// The two halves lead differently on purpose. A title is usually ONE line where
// a description is two, so it earns its presence by size rather than by bulk —
// 20 over the description's 14, which is what keeps a single line of it from
// looking stranded in a two-line box. The description stays on 21, the line
// height the ordinary feed caption already uses. The box takes the taller lead of
// the two, so either can still wrap to its full two lines without being clipped.
const TITLE_LINE = 24;
const DESC_LINE = 21;
const BOX_H = Math.max(TITLE_LINE, DESC_LINE) * COLLAPSED_LINES;
// Long enough to read a description without hurrying and to sit with a title
// rather than watch it leave — a rotation that turns faster than the reader does
// is just motion. The trade is deliberate: at this pace someone scrolling
// briskly past sees one half rather than both, which is the right way round,
// since the cost of missing a line is far smaller than the cost of text moving
// out from under someone still reading it.
const HOLD_MS = 8200;
const FADE_MS = 520;

export default function RotatingCaption({ title, caption, tags, active = true, titleWeight, descWeight, hero = false }: Props) {
  const { t } = useTranslation();
  const styles = useThemedStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  // Real line count of the UNCLAMPED description, from the hidden measuring copy
  // below. 0 until it has been laid out once.
  const [descLines, setDescLines] = useState(0);
  // Same, for the title (hero only) — so the crossfade box can hug the actual text
  // (a 1-line title shouldn't reserve a phantom 2nd line) and the "…" rides up to
  // sit just under whichever half is taller, instead of a fixed 2-line slot.
  const [titleLines, setTitleLines] = useState(0);
  // Which half is currently on top. Only drives pointerEvents — without it the
  // faded-out description still eats taps meant for the title underneath, so a
  // @mention nobody can see would swallow a tap on the card.
  const [showing, setShowing] = useState<0 | 1>(0);
  const fade = useRef(new Animated.Value(0)).current;
  // The end the last fade aimed at, so pausing (card scrolled away) and resuming
  // continues the alternation instead of snapping back to the title.
  const phase = useRef<0 | 1>(0);

  const hasTitle = !!title?.trim();
  const hasCaption = !!caption?.trim();
  const cycles = hasTitle && hasCaption && !expanded;
  // `tags` arrives as a mapped array, and an EMPTY array is truthy — testing it
  // directly buys a stray spacer row on every film with no community.
  const hasTags = Array.isArray(tags) ? tags.length > 0 : !!tags;

  useEffect(() => {
    if (!cycles || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      timer = setTimeout(() => {
        if (cancelled) return;
        const to: 0 | 1 = phase.current === 1 ? 0 : 1;
        // Handing over the taps at the START of the fade, not the end: the
        // outgoing half should stop being interactive the moment it begins to
        // leave, and a setState landing on an animation's last frame is a
        // dropped frame on a card that may also be playing video.
        phase.current = to;
        setShowing(to);
        Animated.timing(fade, { toValue: to, duration: FADE_MS, useNativeDriver: true })
          .start(({ finished }) => { if (finished && !cancelled) step(); });
      }, HOLD_MS);
    };
    step();
    // Only the CHAIN is cancelled; an in-flight fade is left to land. Stopping a
    // native-driven animation is a round trip that can resolve after whatever we
    // set next, which is how a layer ends up stuck half-faded.
    return () => { cancelled = true; clearTimeout(timer); };
  }, [cycles, active, fade]);

  const titleOpacity = useMemo(
    () => fade.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
    [fade],
  );

  // Weight overrides (the Explore hero runs heavier than the feed default); null = stylesheet.
  const titleStyle = [styles.title, titleWeight ? { fontWeight: titleWeight } : null];
  const descWeightStyle = descWeight ? { fontWeight: descWeight } : null;

  if (!hasTitle && !hasCaption) return hasTags ? <View style={styles.wrap}>{tags}</View> : null;

  // Expanded, or only one of the two exists — nothing to rotate between.
  if (!cycles) {
    return (
      <View style={styles.wrap}>
        {hasTitle && <Text style={titleStyle}>{title}</Text>}
        {hasCaption && (
          <MentionText style={[styles.desc, descWeightStyle, hasTitle && styles.descUnderTitle]} text={caption} />
        )}
        {(expanded || hasTags) && (
          <View style={styles.row}>
            {expanded && (
              <TouchableOpacity
                onPress={() => setExpanded(false)}
                hitSlop={{ top: 12, bottom: 12, left: 14, right: 14 }}
                accessibilityRole="button"
                accessibilityLabel={t('a11y.collapse')}
              >
                <Text style={styles.lessBtn}>{t('music.showLess')}</Text>
              </TouchableOpacity>
            )}
            {tags}
          </View>
        )}
      </View>
    );
  }

  const isLong = descLines > COLLAPSED_LINES;

  // Hero: hug the real content. The box is as tall as the TALLER of the (clamped)
  // title and the shown description, so a 1-line title doesn't reserve a phantom
  // 2nd line and the "…" below rides up to sit just under the text. Before either
  // is measured we reserve the full two lines, so the box only ever shrinks to fit
  // (never grows and shoves the grid down). Non-hero keeps the fixed BOX_H.
  const titleShown = Math.min(titleLines || COLLAPSED_LINES, COLLAPSED_LINES);
  const descShown = Math.min(descLines || COLLAPSED_LINES, COLLAPSED_LINES);
  const heroBoxH = Math.max(titleShown * TITLE_LINE, descShown * DESC_LINE);

  // Hero: the "…" rides the crossfade — it tracks the bottom of whichever half is
  // showing, sliding up as the (shorter, higher) description fades in and back down
  // for the taller title. It shares the native-driven `fade` value (a transform, so
  // native-driver-safe), so the slide costs no JS-thread work.
  const moreShiftY = fade.interpolate({
    inputRange: [0, 1],
    outputRange: [titleShown * TITLE_LINE - heroBoxH, descShown * DESC_LINE - heroBoxH],
  });
  const moreControl = (
    <TouchableOpacity
      onPress={() => setExpanded(true)}
      hitSlop={{ top: 12, bottom: 12, left: 14, right: 14 }}
      accessibilityRole="button"
      accessibilityLabel={t('share.more')}
    >
      <Text style={hero ? styles.heroMore : styles.moreBtn}>…</Text>
    </TouchableOpacity>
  );

  return (
    <View style={[styles.wrap, hero && styles.heroWrap]}>
      <View style={[styles.box, hero && { height: heroBoxH }]}>
        {/* Measures the description UNCLAMPED, to learn whether it genuinely
            overflows two lines. Estimating that from character count is wrong on
            both sides — a wide phone, one long word, an emoji — and the cost is
            a single extra text layout on the rarest post type there is. First in
            the tree so it sits beneath the two real layers. */}
        <Text
          style={[styles.desc, descWeightStyle, hero && styles.descHeroSize, styles.measure]}
          onTextLayout={(e) => setDescLines(e.nativeEvent.lines.length)}
        >
          {caption}
        </Text>
        {/* Hero only: the same unclamped trick for the title, so the box can hug a
            1-line title instead of always reserving two. */}
        {hero && (
          <Text
            style={[titleStyle, styles.measure]}
            onTextLayout={(e) => setTitleLines(e.nativeEvent.lines.length)}
          >
            {title}
          </Text>
        )}
        <Animated.View style={[styles.layer, { opacity: titleOpacity }]} pointerEvents="none">
          <Text style={titleStyle} numberOfLines={COLLAPSED_LINES}>{title}</Text>
        </Animated.View>
        <Animated.View style={[styles.layer, { opacity: fade }]} pointerEvents={showing === 1 ? 'auto' : 'none'}>
          <MentionText style={[styles.desc, descWeightStyle, hero && styles.descHeroSize]} numberOfLines={COLLAPSED_LINES} text={caption} />
        </Animated.View>
      </View>
      {(isLong || hasTags) && (
        <View style={styles.row}>
          {isLong && (hero
            ? <Animated.View style={{ transform: [{ translateY: moreShiftY }] }}>{moreControl}</Animated.View>
            : moreControl)}
          {tags}
        </View>
      )}
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  wrap: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm },
  // On the explore hero the caption gets more air: it reads as the video's title block
  // rather than being mushed between the clip and the first row of tiles.
  heroWrap: { paddingTop: SPACING.md - 1, paddingBottom: SPACING.xs },
  // Fixed height so the crossfade never resizes the card: a one-line title and a
  // two-line description swap inside the same box, and the feed below stays
  // exactly where it was.
  box: { height: BOX_H, overflow: 'hidden' },
  // TOP-aligned, not centred. Centring put a one-line title halfway down a
  // two-line box while a two-line description started at the top, so the title
  // appeared to drop every time it came round — the swap has to happen on a
  // shared first line or it reads as movement rather than substitution.
  layer: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-start' },
  measure: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
  title: { color: colors.text, fontSize: 20, lineHeight: TITLE_LINE, fontWeight: '700', letterSpacing: -0.5 },
  desc: { color: colors.text, fontSize: 14, lineHeight: DESC_LINE, fontWeight: '400' },
  // Hero only: a slightly smaller description (13px) than the ordinary 14px feed caption.
  // lineHeight stays DESC_LINE so the box math is unaffected; weight comes from descWeight.
  descHeroSize: { fontSize: 13 },
  descUnderTitle: { marginTop: 2 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 2 },
  moreBtn: {
    color: colors.textTertiary, fontSize: 17, lineHeight: 18, fontWeight: '700',
    paddingRight: SPACING.xs,
    // An ellipsis sits on the BASELINE, near the floor of its line box, so it
    // reads as further from the text above than it measures. Pulled up to close
    // that gap optically; the tags beside it keep their own alignment.
    marginTop: -8,
  },
  // The collapse control shown once the description has been expanded.
  lessBtn: { color: colors.textTertiary, fontSize: 13, fontWeight: '700', paddingRight: SPACING.xs },
  // Explore hero: the same "…" expand control, but with balanced spacing above and
  // below so it sits cleanly beneath the description. The feed's moreBtn yanks it up
  // -8 to hug a tight feed row, which read as cramped on the taller hero.
  heroMore: { color: colors.textTertiary, fontSize: 18, lineHeight: 16, fontWeight: '700', paddingRight: SPACING.xs, marginTop: -4, marginBottom: 3 },
});
