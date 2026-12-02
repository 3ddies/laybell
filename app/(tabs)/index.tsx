import { patchPostList, subscribePostEdited, removeFromPostList, subscribePostDeleted } from '../../lib/postEdits';
import {
  loadAffinityProfileFast, loadSeenPostIds, recordSeenPostIds, scorePost, arrangeFeed,
  EMPTY_PROFILE, type UserAffinityProfile, type ScoreOpts,
} from '../../lib/feedScorer';
import { loadFeedSnapshot, saveFeedSnapshot, SNAPSHOT_AFTER_MS } from '../../lib/feedSnapshot';
import { mergeFreshBelow } from '../../lib/feedMerge';
import { markHomePainted } from '../../lib/startupGate';
import { fullImagePreviewProps, feedImageUri } from '../../lib/mediaPreview';
import { formatCount } from '../../lib/format';
import { fetchGirlSpaceCommunityIds } from '../../lib/communities';
import { captionEchoesTitle, names, songCreditLine, songIsLinkOnly, songPlaysFor } from '../../lib/postSong';
import { ambientMixFor, videoSoundFor, type AmbientMix } from '../../lib/songMix';
import FeedVideo from '../../components/FeedVideo';
import TimedStickers from '../../components/TimedStickers';
import CompositionBadge from '../../components/CompositionBadge';
import CompositionPlayer from '../../components/CompositionPlayer';
import { hasPostStickers } from '../../lib/stickerTiming';
import { setPlaybackPosition } from '../../lib/playbackClock';
// FlashList v2: RECYCLES card views instead of mounting/destroying them while
// scrolling — the structural fix for mount-burst micro-hitches (same philosophy
// as the video player pool). Recycling means components receive a NEW item
// without remounting, so all cell-local state carries reset guards (see the
// key={item.id} on SlideshowCarousel, resetKey on ElasticSwipeView, the
// render-phase resets in FeedVideo/TaggedPeopleButton/useAutoTranslate).
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { useRouter, useFocusEffect } from 'expo-router';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import LaybellBell from '../../components/LaybellBell';
import { isSwipeTap } from '../../contexts/PagerContext';
import {
  setVisibleVideoId, setWarmVideoIds, setFeedFastScrolling, setFeedFocused, resetFeedVideo, useCardPlayback, getVisibleVideoId,
} from '../../lib/feedVideo';
import { acquireFeedPlayer, releaseFeedPlayer } from '../../lib/feedVideoPool';
import { feedChromeTop, feedDragEnd, feedDragStart, isFeedChromeTopHidden, onFeedChromeTop, setFeedChromeHidden, settleFeedChrome, trackFeedScroll } from '../../lib/feedChrome';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  View, Text, StyleSheet,
  TouchableOpacity, Platform,
  RefreshControl, Dimensions, Modal, Animated, ActivityIndicator, Easing,
} from 'react-native';
import { FeedSkeleton } from '../../components/Skeleton';
import { useReduceMotion } from '../../lib/a11y';

const SCREEN_W = Dimensions.get('window').width;

// How far the header's shadow reaches past its edge. Short: the job is to give
// the bar depth, not to lay a band of shade over the top of the feed.
const HEADER_FADE = 11;

// The bell and the messages button are ~28-31pt glyphs with 2pt of padding, so
// their real target was ~32pt — under the 44pt minimum, and you had to land the
// tap almost dead centre.
//
// hitSlop rather than padding on purpose: padding would widen the views and
// shift the header, and the two glyphs are deliberately NOT height-matched (see
// the note at the messages button). This grows only the touch area.
//
// left/right is 8, not 12: headerRight puts a 16pt gap between the two buttons,
// so 8 a side meets exactly in the middle. Any more and their hit areas would
// overlap, which turns a tap in the gap into a coin toss.
const HEADER_HIT_SLOP = { top: 12, bottom: 12, left: 8, right: 8 } as const;
const SCREEN_H = Dimensions.get('window').height;
const MAX_VIDEO_H = SCREEN_W * 1.25; // cap feed video at 4:5 so tall (9:16) clips aren't too long
// A feed item that should drive the video gate: a video post, a slideshow whose
// slides include a video, or a VIDEO AD.
//
// Ads used to be excluded here, on the reasoning that "SponsoredCard owns its
// own creative". It does not — it renders the same pooled <FeedVideo> and reads
// the same store (useCardPlayback), so it needs this gate to name it before its
// video mounts at all. Excluding ads meant `visibleVideoId` could never be an ad
// id, so a video ad's player never mounted, it never autoplayed, and even its
// mute button (also gated on isVisibleVideo) never appeared. Owner-confirmed
// 2026-08-11. Simple shop ads are unaffected: those are `type: 'image'` with a
// song_url and play through their own preview strip, not this gate.
//
// Ads still stay OUT OF THE WARM SET — that loop has its own `__ad` filter and
// keeps it, so SponsoredCard's "isVisibleVideo means exactly 'this ad is the
// visible video'" stays true and a merely-approaching ad does not pre-buffer.
const isPlayableVideoItem = (it: any): boolean => !!it && (
  (it.type === 'video' && !!it.media_url) ||
  (isSlideshow(it.type) && Array.isArray(it.slides) && it.slides.some((s: any) => s?.type === 'video'))
);
// The author-header band at the top of every card: 38px avatar +
// 2×(SPACING.sm+2) padding. Media is the header's immediate next sibling, so
// this doubles as the offset from a card's top to the top of its video FRAME.
// Holds for SPONSORED cards too — SponsoredCard's header/brandAvatar styles are
// identical to these, which is what lets a video ad go through the same
// whole-frame test. Keep in sync with styles.postHeader/avatar AND
// SponsoredCard's header/brandAvatar if either ever changes.
const CARD_HEADER_H = 58;
// How tall a card's video frame actually renders. These are the SAME
// expressions the card itself uses (styles.postVideo's height below,
// SlideshowCarousel's width ÷ aspectRatio), so the "is the whole frame on
// screen" test measures the real rectangle instead of estimating it.
// 0 for cards that have no video frame at all.
// A React composition's frame is a different shape than one clip: side-by-side is
// ~twice as wide (so each half is uncropped), top-and-bottom ~twice as tall.
const compAspectFactor = (kind?: string | null): number =>
  kind === 'side_by_side' ? 2 : kind === 'top_bottom' ? 0.5 : 1;
const videoFrameH = (it: any): number => {
  if (!it) return 0;
  if (it.type === 'video') return Math.min(SCREEN_W / (aspectToNumber(it.aspect_ratio, 16 / 9) * compAspectFactor(it.composition_kind)), MAX_VIDEO_H);
  if (isSlideshow(it.type)) return Math.round(SCREEN_W / (aspectToNumber(it.aspect_ratio, 1) || 1));
  return 0;
};
// Slack on "the entire frame is on screen": absorbs sub-pixel layout rounding
// and the fact that CARD_HEADER_H is a constant rather than a measurement.
// Deliberately small — the whole point of the rule is that the frame is
// genuinely all the way in before it takes over.
const FRAME_SETTLE_SLACK = 6;
// Last resort WHILE THE FINGER IS STILL MOVING (see the resolver's pickup
// rule): a frame this close to complete may take over rather than let the feed
// fall silent for the handful of pixels between one card leaving and the next
// arriving in full.
const FRAME_NEAR_RATIO = 0.9;
// How much NEARER the focus line the other neighbour must be before the second
// pooled player moves to it. Only has to beat the couple of pixels a twitch or
// a resting thumb produces; it is tiny next to the several hundred px a video
// still has to travel after winning this before it can become the active one,
// so the incoming video is always warm well ahead of its handoff.
const WARM_SWITCH_MARGIN = 80;
// Home feed candidate POOL — how many recent posts we pull to sample the shown
// arrangement from (see lib/feedScorer.arrangeFeed). Bigger = more genuinely
// different content per refresh; capped by how many posts actually exist.
const POOL_SIZE = 120;
// The feed paints ONCE, fully arranged (organic + spotlights + ads), so nothing
// is ever seen jumping. The promoted layer (spotlight/ad backends + per-campaign
// AsyncStorage reads) sits on that first-paint path, so it's raced against this
// budget: if it hasn't resolved in time we paint the organic order alone rather
// than hold the skeleton — a rare slow/failed fetch degrades, it never blocks.
// The promoted fetch runs CONCURRENTLY with the core posts fetch (see
// promotedPromise in fetchPosts), so it's usually already resolved by the time
// we weave — this budget is just a backstop for a degraded backend: if the
// promoted layer still isn't ready this long after we're ready to paint, we
// paint the organic order alone rather than keep the user waiting.
const PROMOTED_BUDGET_MS = 900;
// Race a promise against a time budget; rejects on timeout so the caller's
// catch can fall back. (setTimeout, not a library, to avoid a dependency here.)
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('promoted-timeout')), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

// Map a feed post to a playable audio Track.
const toTrack = (p: any): Track => ({
  id: p.id, uri: p.media_url, caption: p.caption,
  artist: p.profiles?.display_name ?? '', cover: p.cover_url ?? null,
});
import { useEffect, useState, useCallback, useRef, useMemo, memo, type ReactNode } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';
import { Image as ExpoImage } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { bumpBadge } from '../../lib/badges';
import { SPACING, RADIUS, SHADOWS, GRADIENTS, type ThemePalette } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../contexts/ThemeContext';
import { useStickerCapture } from '../../contexts/StickerCaptureContext';
import { useTranslation } from '../../contexts/LanguageContext';
import { timeAgo } from '../../lib/timeAgo';
import { useNowPlaying, useVideoMuted, useAudioControls, type Track } from '../../contexts/AudioContext';
import { attachEngagementCountsAll } from '../../lib/postCounts';
import { cfStreamThumbnail } from '../../lib/cast';
import { createNotification } from '../../lib/createNotification';
import { selection, impactLight } from '../../lib/haptics';
import { usePostOptions } from '../../contexts/PostOptionsContext';
import { useShare } from '../../contexts/ShareContext';
import { useLinkGuard } from '../../contexts/LinkGuardContext';
import { useListenMode } from '../../contexts/ListenModeContext';
import { isAudioPost } from '../../lib/genres';
import { fetchBlockedIds } from '../../lib/blocks';
import { countGroupUnread } from '../../lib/groups';
import {
  fetchFeedSpotlights, mergeSpotlights, rankSpotlight,
  recordSpotlightImpression, recordSpotlightTap, type SpotlightMeta,
} from '../../lib/spotlight';
import {
  fetchFeedAds, injectFeedAds, recordAdImpression,
  type AdViewer,
} from '../../lib/ads';
import { openAdOptions } from '../../contexts/AdOptionsContext';
import { openAdCta } from '../../contexts/AdCtaContext';
import SponsoredCard from '../../components/SponsoredCard';
import { useProfile } from '../../contexts/ProfileContext';
import AddToPlaylistModal from '../../components/AddToPlaylistModal';
import CommentsSheet from '../../components/CommentsSheet';
import ElasticSwipeView from '../../components/ElasticSwipeView';
import FollowButton from '../../components/FollowButton';
import BadgeEmblem from '../../components/BadgeEmblem';
import { aspectToNumber } from '../../lib/aspectRatio';
import { trackVideoProgress } from '../../lib/viewTracker';
import TrackRow from '../../components/TrackRow';
import SongSquareCard from '../../components/SongSquareCard';
import { parseFeatures } from '../../lib/features';
import StoriesTray from '../../components/StoriesTray';
import PeopleRow from '../../components/PeopleRow';
import ShopCard from '../../components/ShopCard';
import PromoCard from '../../components/PromoCard';
import PendingUploads from '../../components/PendingUploads';
import PostCelebration from '../../components/PostCelebration';
import Spinner from '../../components/Spinner';
import { useUploadQueue } from '../../contexts/UploadQueueContext';
import StoryAvatar from '../../components/StoryAvatar';
import SongAttribution from '../../components/SongAttribution';
import SlideshowCarousel from '../../components/SlideshowCarousel';
import ZoomableView from '../../components/ZoomableView';
import { useDoubleTapLike } from '../../components/DoubleTapLike';
import MentionText from '../../components/MentionText';
import TranslatableText from '../../components/TranslatableText';
import TaggedPeopleButton from '../../components/TaggedPeopleButton';
import SocialProofBubble from '../../components/SocialProofBubble';
import { fetchSocialProof, loadDismissed, addDismissed, type ProofActor, type PostProof } from '../../lib/socialProof';
import SocialReplySheet, { type ReplyTarget } from '../../components/SocialReplySheet';
import CommunityTag from '../../components/CommunityTag';
import RotatingCaption from '../../components/RotatingCaption';
import { isFilm } from '../../lib/tv';
import { parseSlides, isSlideshow } from '../../lib/slideshow';
import { useStories } from '../../contexts/StoriesContext';
import { usePostMusicActions, usePostMusicMuted } from '../../contexts/PostMusicContext';
import type { SourceRect } from '../../lib/stories';
import { postPrivacy } from '../../lib/postPrivacy';

type Post = {
  id: string;
  type: string;
  media_url: string;
  caption: string;
  created_at: string;
  user_id: string;
  profiles: {
    username: string;
    display_name: string;
    avatar_url: string | null;
  };
  likes: { count: number }[];
  comments: { count: number }[];
  save_count?: number;
  aspect_ratio?: string | null;
  // Remix (lib/composition) — marks a composition and its layout; the feed shows
  // the creator's clip with a badge, the post viewer plays the two together.
  composition_kind?: 'side_by_side' | 'top_bottom' | 'pip' | 'green_screen' | 'add' | null;
  source_post_id?: string | null;
  source_trim_start?: number | null;
  source_trim_end?: number | null;
  captions?: unknown[] | null; // vertical-video story-style captions (jsonb array)
  timed_captions?: unknown[] | null; // the ones timed to part of the clip (lib/stickerTiming)
  stream_count?: number;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  duration_seconds?: number | null;
  // The movie-shelf display name, set only on films (Premium+). Present at
  // runtime already — the feed query selects *.
  film_title?: string | null;
  // 'processing' until Cloudflare finishes encoding — the card shows an
  // honest pill instead of mounting a player whose manifest would 404.
  video_status?: string | null;
  genre?: string | null;
  song_id?: string | null;
  // True when the song is a CREDIT only (music video) — see lib/postSong.
  song_link_only?: boolean | null;
  // Which part of the song plays, and how loud it and the video are. Null on a
  // post published without the sound editor (lib/songMix).
  song_start_sec?: number | null;
  song_volume?: number | null;
  video_volume?: number | null;
  song_title?: string | null;
  song_artist?: string | null;
  song_artist_id?: string | null;
  tagged_user_ids?: string[] | null;
  community_id?: string | null;
  community_hashtag?: string | null;
  community_tags?: { id: string; hashtag: string }[] | null;
  // Present only on served spotlight instances (see lib/spotlight.ts) — drives
  // the Spotlight tag and impression/tap reporting. Spotlights rank via
  // computeSpotlightScore (launch boost → performance, floored), not scorePost.
  __spotlight?: SpotlightMeta;
};

type PostCardProps = {
  item: Post;
  isOwn: boolean;
  isLiked: boolean;
  isSaved: boolean;
  audioActive: boolean;
  /** Render this song as the square poster card rather than a TrackRow. */
  songSquare: boolean;
  videoMuted: boolean;
  songMuted: boolean;
  onProfile: (item: Post) => void;
  /** Open a profile by id — used by credited collaborators, who are not the poster. */
  onProfileId: (id: string) => void;
  onOptions: (item: Post) => void;
  onOpenPost: (item: Post, src?: SourceRect, index?: number) => void;
  onOpenReel: (item: Post, src?: SourceRect) => void;
  onComments: (item: Post) => void;
  /** Tap the like COUNT (not the heart) → who liked / reposted / saved. */
  onLikesPress: (item: Post) => void;
  onPlayTrack: (item: Post) => void;
  onExpandTrack: (item: Post) => void;
  onToggleMuted: () => void;
  onToggleSongMute: () => void;
  onLike: (item: Post) => void;
  onSave: (item: Post) => void;
  onShare: (item: Post) => void;
  // A slideshow video slide turned its audio on/off → pause/resume its song.
  onSlideAudioActive: (item: Post, active: boolean) => void;
  /** Raised while a pinch is live on this card's photo, so the feed can stop
   *  scrolling underneath the gesture. */
  onMediaZoom?: (zooming: boolean) => void;
  /** People you follow who liked/reposted this — the IG-style social-proof bubble. */
  proofData?: PostProof;
  /** Tap the bubble → open a reply (a DM with this post attached). */
  onReplyProof: (actor: ProofActor, item: Post) => void;
  /** Swipe the bubble away → stop showing it for this post. */
  onDismissProof: (item: Post) => void;
  /** Just-posted celebration overlay (confetti + View/Share), drawn over this card's
   *  video. Set only on the freshly-pinned post; undefined on every other card. */
  celebration?: ReactNode;
};

// Memoized so that toggling a like/save on one post (which changes the feed's
// liked/saved sets) only re-renders that card — not all ~50 rows. All callbacks
// from HomeScreen are referentially stable, and `item` keeps its reference for
// unchanged posts, so React.memo's shallow compare skips them.
/**
 * Who the square song card should credit, or null to credit nobody.
 *
 * A song posted by its own artist needs no artist line: the post header sits
 * directly above the card with that person's avatar and name on it, so printing
 * it again inside the artwork is the same fact twice. The line earns its place
 * only when the song is somebody ELSE's — a repost — where without it the card
 * reads as though the poster made the track.
 *
 * `song_artist` is how a post credits a track it did not make. It is null on
 * every audio post today, because the home feed has no repost surface: reposts
 * live in their own table and drive the profile tab, not this list. So this
 * currently returns null every time, and that is correct rather than dead — it
 * is the branch that keeps working the day reposts do reach the feed.
 *
 * The title is checked too, since artists routinely name themselves in it
 * ("Stay - 3ddie"), using the SAME predicate as songCreditLine so the two cannot
 * disagree about what counts as already-named.
 */
function songSquareArtist(item: Post): string | null {
  const credited = (item as any).song_artist?.trim?.() || '';
  if (!credited) return null;
  const poster = item.profiles?.display_name || item.profiles?.username || '';
  if (names(poster, credited)) return null;          // the poster IS the artist
  if (names(item.caption, credited)) return null;    // the title already says it
  return credited;
}

const PostCard = memo(function PostCard({
  item, isOwn, isLiked, isSaved, audioActive, songSquare, videoMuted, songMuted,
  onProfile, onProfileId, onOptions, onOpenPost, onOpenReel, onComments, onLikesPress, onPlayTrack, onExpandTrack, onToggleMuted, onToggleSongMute, onLike, onSave, onShare, onSlideAudioActive, onMediaZoom, proofData, onReplyProof, onDismissProof, celebration,
}: PostCardProps) {
  const { colors, mode } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  // Per-card playback subscription (lib/feedVideo): this card re-renders on a
  // viewability/gate change ONLY when its own booleans flip — the rest of the
  // list isn't touched (not even a memo compare).
  // isVisibleVideo → centered OR near-viewport neighbor: mounts the player.
  // shouldPlayVideo → mounted AND centered AND settled/focused: actually plays.
  const { isVisibleVideo, shouldPlayVideo } = useCardPlayback(item.id);
  const likeCount = item.likes[0]?.count || 0;
  // Action-row count labels read white (colors.text) in the obsidian dark theme —
  // its muted grey (#A0A0A0) is too dim there. The grey + light themes keep their
  // secondary grey, which already has enough contrast.
  const countColor = mode === 'dark' ? colors.text : colors.textSecondary;
  const commentCount = item.comments[0]?.count || 0;
  const saveCount = item.save_count || 0;
  // Creator engagement privacy (post_privacy.sql): hide the like/save COUNT, and
  // hide the comment affordance entirely, when the post — or its author's account
  // default — asks for it. The like/save ACTIONS stay; only the numbers go.
  const priv = postPrivacy(item);
  // The action row tightens when the post has little engagement and opens up as its
  // counts appear — a fresh post reads as one compact cluster, not spread-out icons.
  const engagedActions = ((likeCount > 0 && !priv.hideLikes) ? 1 : 0) + ((commentCount > 0 && !priv.commentsDisabled) ? 1 : 0) + ((saveCount > 0 && !priv.hideSaves) ? 1 : 0);
  const actionRowGap = engagedActions === 0 ? 10 : engagedActions === 1 ? 16 : 22;
  const imgRef = useRef<any>(null);
  const vidRef = useRef<any>(null);
  const slideRef = useRef<any>(null);
  // Simple like pop: a quick scale bounce on the heart when tapped.
  const likeScale = useRef(new Animated.Value(1)).current;
  // Recycling reset (FlashList reuses this instance across items): a mid-bounce
  // like-pop must not ride onto the next post's heart.
  useEffect(() => { likeScale.stopAnimation(); likeScale.setValue(1); }, [item.id, likeScale]);
  // Pinch-to-zoom state. `zooming` raises the card over its neighbours for the
  // duration of the gesture; gestureSincePress lets the tap that ends a pinch
  // know it was part of a zoom and not an intent to open the post.
  const [zooming, setZooming] = useState(false);
  const gestureSincePress = useRef(false);
  // Normalized (0..1, top-left) touch point of the last press on the photo, so a
  // press-and-hold lifts the subject UNDER the finger, not the whole foreground.
  const pressPt = useRef({ x: 0.5, y: 0.5 });
  // Press-and-hold a photo to lift its subject into a sticker (Threads-style). Only shown
  // when the build + device support the on-device cutout (modules/laybell-subject-lift).
  const { capture: captureSticker, available: stickerAvail } = useStickerCapture();
  // Recycled into a different post mid-pinch: clear the lift, and release the
  // feed's scroll lock, or the list would stay frozen with no gesture running.
  // Where this card's video has reached, and how long it runs, in ms. A REF, not
  // state: it changes on every timeUpdate and is read only when the artwork of a
  // music video is tapped, so holding it in state would re-render the whole card
  // several times a second to feed one tap handler.
  // Stamped with the post it describes: the handoff re-reads this AFTER opening
  // an audio stream, by which time a fast scroll may have recycled this card
  // onto something else, and the numbers would then be a different video's.
  const videoPlaybackRef = useRef({ postId: '', positionMs: 0, durationMs: 0 });
  useEffect(() => {
    setZooming(false);
    gestureSincePress.current = false;
    videoPlaybackRef.current = { postId: item.id, positionMs: 0, durationMs: 0 };
    onMediaZoom?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);
  const popLike = () => {
    likeScale.setValue(1);
    Animated.sequence([
      Animated.timing(likeScale, { toValue: 1.3, duration: 110, useNativeDriver: true }),
      Animated.spring(likeScale, { toValue: 1, friction: 3, useNativeDriver: true }),
    ]).start();
  };
  // Double-tap the media → like (never un-like) + heart burst; also bounce the
  // action-row heart to match. The existing single-tap open is routed through
  // onMediaTap, which defers it briefly so a double-tap doesn't also open.
  const { onTap: onMediaTap, heart } = useDoubleTapLike({
    isLiked,
    onLike: () => { popLike(); onLike(item); },
  });

  // ── Posts that have a NAME as well as a caption ────────────────────────────
  // A film's is film_title; a music video's is the track it is a video of. Both
  // take the alternating block (RotatingCaption); everything else keeps the
  // plain caption row. songCreditLine folds the artist in only when the song
  // title does not already carry it.
  const filmTitle = isFilm(item) && item.film_title?.trim() ? item.film_title.trim() : null;
  // Kept separate from filmTitle because it also decides the artwork pulse: the
  // song's pill only comes down where THIS line is what the card is showing.
  const songTitle =
    !filmTitle && item.type === 'video' && songIsLinkOnly(item) && item.song_title?.trim()
      ? songCreditLine(item.song_title, item.song_artist)
      : null;
  const rotatingTitle = filmTitle ?? songTitle;
  // A caption that only restates the credit is dropped, not alternated with it —
  // rotating "Break that · 3ddie" against "Break that - 3ddie" would be the very
  // repetition the title line just removed. The post then simply shows its name.
  const rotatingCaption =
    rotatingTitle && captionEchoesTitle(item.caption, rotatingTitle, item.song_artist)
      ? ''
      : item.caption ?? '';

  // The social-proof bubble (a friend who liked/reposted), overlaid bottom-left on
  // the media. One bubble — the most recent — matching Instagram and the shot the
  // owner shared. `hasProof` also lifts the tagged-people chip up so the two never
  // sit on top of each other.
  const hasProof = !!(proofData && proofData.actors.length);
  const proof = hasProof ? (
    <View style={styles.proofWrap} pointerEvents="box-none">
      {/* Keyed by post+lead so a recycled cell always gets a FRESH bubble —
          never one left at opacity 0 / shoved offscreen by a prior swipe. */}
      <SocialProofBubble
        key={`${item.id}:${proofData!.actors[0].id}`}
        actors={proofData!.actors}
        total={proofData!.total}
        onReply={(actor) => onReplyProof(actor, item)}
        onDismiss={() => onDismissProof(item)}
        onExpand={() => onLikesPress(item)}
      />
    </View>
  ) : null;

  return (
    <View style={styles.postCard}>
      {/* Header */}
      <TouchableOpacity style={styles.postHeader} onPress={() => onProfile(item)}>
        <StoryAvatar
          userId={item.user_id}
          avatarUrl={item.profiles?.avatar_url}
          name={item.profiles?.display_name}
          size={38}
          onPressProfile={() => onProfile(item)}
          showPresence
        />
        <View style={styles.postHeaderInfo}>
          <View style={styles.postNameRow}>
            <Text style={styles.postDisplayName} numberOfLines={1}>{item.profiles?.display_name}</Text>
            <BadgeEmblem profile={item.profiles} ownerId={item.user_id} size={13} />
            {!!item.__spotlight && (
              <View style={styles.spotPill}>
                <Ionicons name="sparkles" size={12} color={colors.primaryLight} />
                <Text style={styles.spotPillText}>Spotlight</Text>
              </View>
            )}
          </View>
          <Text style={styles.postUsername}>
            @{item.profiles?.username} · {timeAgo(item.created_at)}
          </Text>
        </View>
        <FollowButton userId={item.user_id} />
        <TouchableOpacity
          style={styles.typeIconWrap}
          onPress={() => onOptions(item)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
      </TouchableOpacity>

      {/* Media */}
      {item.type === 'image' && item.media_url && (
        <TouchableOpacity
          ref={imgRef}
          activeOpacity={1}
          // Cleared on every fresh press so a pinch can mark itself and the tap
          // that ends it knows not to open the post.
          onPressIn={(e) => {
            gestureSincePress.current = false;
            const { locationX, locationY } = e.nativeEvent;
            const asp = aspectToNumber(item.aspect_ratio, 1) || 1;
            const h = SCREEN_W / asp;
            pressPt.current = {
              x: Math.min(1, Math.max(0, locationX / SCREEN_W)),
              y: h > 0 ? Math.min(1, Math.max(0, locationY / h)) : 0.5,
            };
          }}
          onPress={() => {
            if (gestureSincePress.current) return;
            onMediaTap(() => imgRef.current?.measureInWindow((x: number, y: number, w: number, h: number) => onOpenPost(item, { x, y, width: w, height: h })));
          }}
          // Press-and-hold the photo → lift its subject into a saved sticker. Uses the
          // already-cached display image, so there's no extra download.
          onLongPress={stickerAvail && item.media_url ? () => {
            if (gestureSincePress.current) return;
            const u = feedImageUri(item.media_url!);
            if (u) captureSticker(u, pressPt.current);
          } : undefined}
          delayLongPress={350}
          // Lifted over its neighbours only WHILE pinching. FlashList cells are
          // siblings, so at rest z-order is paint order and a zoomed image would
          // slide under the next post. Applied transiently because a permanently
          // raised cell changes how every card composites.
          style={zooming && { zIndex: 30, elevation: 30 }}
        >
          {/* Two-finger pinch peek. Springs back on release (see resetOnRelease)
              — in a feed, holding the zoom would arm the one-finger pan and eat
              the scroll gesture. */}
          <ZoomableView
            width={SCREEN_W}
            height={SCREEN_W / aspectToNumber(item.aspect_ratio, 1)}
            // Explicit rather than relying on flex stretch: this style lands on
            // the view the scale transform rides, and a box that is not exactly
            // the image's would put the zoom's origin off-centre.
            style={styles.zoomWrap}
            resetOnRelease
            onGesture={() => { gestureSincePress.current = true; }}
            onZoomChange={(z) => { setZooming(z); onMediaZoom?.(z); }}
          >
            {/* expo-image: decodes at DISPLAYED size (RN Image decodes the full
                multi-MP original — memory spikes + dropped frames mid-scroll). */}
            <ExpoImage
              // A ~1440px display variant, not the full multi-MP upload — the feed card
              // never shows more, and the fullscreen viewer keeps the full file for zoom.
              source={{ uri: feedImageUri(item.media_url) }}
              // The small copy (or a blurred placeholder) while the photo loads,
              // then a fade — never an empty box (lib/mediaPreview).
              {...fullImagePreviewProps(item as any)}
              // Recycled cells must never flash the PREVIOUS post's image while
              // the new one decodes — recyclingKey clears the view on reuse.
              recyclingKey={item.id}
              // Card color, not black: this is what shows while the photo
              // decodes, and a black rectangle flashing inside a light feed is
              // the same jarring thing the letterbox bars were.
              style={[styles.postMedia, { aspectRatio: aspectToNumber(item.aspect_ratio, 1), backgroundColor: colors.background }]}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
          </ZoomableView>
          {!!item.song_id && (
            <TouchableOpacity style={styles.videoAudioBtn} onPress={onToggleSongMute}>
              {/* On a dark media pill — always white, never the theme text color
                  (which is black in light mode → the button looked blacked out). */}
              <Ionicons name={songMuted ? 'volume-mute' : 'volume-high'} size={18} color="#fff" />
            </TouchableOpacity>
          )}
          {!!item.song_id && (
            <SongAttribution songId={item.song_id} title={item.song_title} artist={item.song_artist} artistId={item.song_artist_id} />
          )}
          <TaggedPeopleButton userIds={item.tagged_user_ids} style={hasProof ? styles.tagBtnOverlayRaised : styles.tagBtnOverlay} />
          {heart}
          {proof}
        </TouchableOpacity>
      )}

      {isSlideshow(item.type) && (
        <View ref={slideRef}>
          {/* key={item.id}: the carousel holds REAL local state (slide index,
              scroll-x, unmute) that must never carry onto a recycled cell's
              new post. Keying just this subtree remounts only the carousel —
              the rest of the card still recycles. */}
          <SlideshowCarousel
            key={item.id}
            slides={parseSlides(item)}
            width={SCREEN_W}
            aspectRatio={aspectToNumber(item.aspect_ratio, 1)}
            active={shouldPlayVideo}
            postId={item.id}
            // The CARD's own color, so a slide that does not fill the frame is
            // bordered by the page rather than by black bars. Black belongs to
            // the reel viewer, where the bars are the room the photo hangs in;
            // on a card in a light feed it read as the photo having been cropped
            // and the gap filled in.
            letterbox={colors.background}
            onVideoAudioActiveChange={(a) => onSlideAudioActive(item, a)}
            // Tapping a slideshow opens REELS, not the post viewer. It is the
            // same full-screen surface a video tap leads to, so the format stops
            // being a dead end in the feed — and it is how someone arrives in
            // the reels flow without having gone looking for it. Reels itself
            // still rarely serves slideshows; see the damping in feedScorer.
            onOpen={() => onMediaTap(() => slideRef.current?.measureInWindow((x: number, y: number, w: number, h: number) => onOpenReel(item, { x, y, width: w, height: h })))}
          />
          {!!item.song_id && (
            <SongAttribution songId={item.song_id} title={item.song_title} artist={item.song_artist} artistId={item.song_artist_id} />
          )}
          <TaggedPeopleButton userIds={item.tagged_user_ids} style={hasProof ? styles.tagBtnOverlayRaised : styles.tagBtnOverlay} />
          {heart}
          {proof}
        </View>
      )}

      {isAudioPost(item.type) && songSquare && (
        <SongSquareCard
          postId={item.id}
          title={item.caption || ''}
          // DJ edit of someone else's track → show their avatar credit top-right and drop
          // the plain text artist line (it would say the same thing twice).
          artist={item.song_artist_id && item.song_artist_id !== (item as any).user_id ? null : songSquareArtist(item)}
          originalArtistId={item.song_artist_id && item.song_artist_id !== (item as any).user_id ? item.song_artist_id : null}
          originalSongId={item.song_id ?? null}
          originalSongTitle={item.song_title ?? null}
          features={parseFeatures((item as any).features)}
          cover={item.cover_url ?? item.thumbnail_url ?? null}
          onOpen={() => onExpandTrack(item)}
          onOpenProfile={onProfileId}
        />
      )}

      {isAudioPost(item.type) && !songSquare && (
        <View style={styles.audioCardWrap}>
          <TrackRow
            caption={item.caption}
            artist={item.profiles?.display_name}
            username={item.profiles?.username}
            streams={item.stream_count}
            cover={item.cover_url}
            avatarUrl={item.profiles?.avatar_url}
            duration={item.duration_seconds}
            isPlaying={audioActive}
            trackId={item.id}
            // In the feed the cover is the post's hero image, not a list
            // thumbnail — the playing/paused bars go beside the transport
            // control rather than over the artwork.
            indicator="button"
            onPlay={() => onPlayTrack(item)}
            onCoverPress={() => onExpandTrack(item)}
            onOptions={() => onOptions(item)}
          />
        </View>
      )}

      {item.type === 'video' && item.media_url && (
        <View>
          <TouchableOpacity
            ref={vidRef}
            activeOpacity={1}
            onPress={() => onMediaTap(() => vidRef.current?.measureInWindow((x: number, y: number, w: number, h: number) => onOpenReel(item, { x, y, width: w, height: h })))}
          >
            <View style={[styles.postVideo, { height: Math.min(SCREEN_W / (aspectToNumber(item.aspect_ratio, 16 / 9) * compAspectFactor(item.composition_kind)), MAX_VIDEO_H), backgroundColor: colors.background }]}>
              {/* Thumbnail for every card; the real player mounts only for the
                  visible card and its nearest video neighbors (pre-warmed, paused)
                  so fast scrolling never spins up a player per row while landing
                  on a video still plays instantly. */}
              {/* Same derived-poster fallback as the reel viewer: a video with
                  no stored thumbnail used to render NOTHING under the player,
                  so landing on it showed an empty card until the first frame
                  decoded. Cloudflare serves a poster for every Stream VOD at a
                  URL derivable from its manifest. */}
              {(() => {
                const thumb = item.thumbnail_url ?? cfStreamThumbnail(item.media_url);
                return thumb ? (
                  <ExpoImage source={{ uri: thumb }} recyclingKey={item.id} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory-disk" />
                ) : null;
              })()}
              {isVisibleVideo && item.video_status !== 'processing' && (
                item.composition_kind ? (
                  // React composition (lib/composition): play the two together in
                  // the chosen layout, right here in the feed. AppVideo is idle-aware;
                  // 'pause' + the focus gate keep it from holding the screen awake.
                  <CompositionPlayer
                    clipUri={item.media_url}
                    kind={item.composition_kind}
                    sourcePostId={item.source_post_id ?? null}
                    sourceTrimStart={item.source_trim_start}
                    sourceTrimEnd={item.source_trim_end}
                    clipDurationSec={item.duration_seconds}
                    active={shouldPlayVideo}
                    muted={songPlaysFor(item) ? videoSoundFor(item, songMuted).muted : videoMuted}
                    idleBehavior="pause"
                    chrome={false}
                    clipPoster={item.thumbnail_url}
                    onProgress={(pos, dur) => {
                      videoPlaybackRef.current = { postId: item.id, positionMs: pos, durationMs: dur };
                      setPlaybackPosition(item.id, pos / 1000);
                      trackVideoProgress(item.id, pos, dur);
                    }}
                    style={StyleSheet.absoluteFill}
                  />
                ) : (
                // POOLED player (lib/feedVideoPool): assignment is a cheap
                // source swap on a persistent player — no creation, no freeze —
                // so it can happen while scrolling and starts feel instant.
                // The card's thumbnail above stays visible until the first
                // frame is ready (FeedVideo hides its surface until then).
                <FeedVideo
                  id={item.id}
                  uri={item.media_url}
                  play={shouldPlayVideo}
                  // Under its song a video is silent — unless its post's sound mix
                  // keeps some of its own sound (lib/songMix).
                  muted={songPlaysFor(item) ? videoSoundFor(item, songMuted).muted : videoMuted}
                  volume={songPlaysFor(item) ? videoSoundFor(item, songMuted).volume : 1}
                  // Feed watching counts toward views (muted autoplay included) —
                  // the tracker accumulates genuine watch time across surfaces and
                  // the server enforces the per-user/device caps.
                  onProgress={(pos, dur) => {
                    videoPlaybackRef.current = { postId: item.id, positionMs: pos, durationMs: dur };
                    // Timed captions follow this (components/TimedStickers).
                    setPlaybackPosition(item.id, pos / 1000);
                    trackVideoProgress(item.id, pos, dur);
                  }}
                />
                )
              )}
              {/* A row whose video is still ENCODING (its session died mid-wait
                  — boot recovery flips it ready shortly): mounting the player
                  would just 404 into a black rectangle, so say what's true
                  instead. */}
              {item.video_status === 'processing' && (
                <View style={styles.encodingPill} pointerEvents="none">
                  <Spinner size={12} thickness={2} color="#fff" />
                  <Text style={styles.encodingPillText}>{t('upload.almostDone')}</Text>
                </View>
              )}
              {/* Remix / Sequence pill (lib/composition). The feed keeps its
                  pooled, idle-aware player and shows the creator's own clip; this
                  marks it as a composition, and opening the post plays the two
                  together (CompositionPlayer). */}
              {item.composition_kind ? (
                <CompositionBadge kind={item.composition_kind} style={styles.compositionBadge} />
              ) : null}
              {/* A vertical clip's story-style captions, so the feed shows them
                  too (not just the reel). Positioned over the card frame; the
                  same normalized data the reel uses, clipped to the card. Timed
                  captions come and go with the playhead (lib/stickerTiming). */}
              {hasPostStickers(item.captions, item.timed_captions) ? (
                <View style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]} pointerEvents="none">
                  <TimedStickers
                    postId={item.id}
                    captions={item.captions}
                    timedCaptions={item.timed_captions}
                    frameW={SCREEN_W}
                    frameH={Math.min(SCREEN_W / aspectToNumber(item.aspect_ratio, 16 / 9), MAX_VIDEO_H)}
                  />
                </View>
              ) : null}
              {heart}
              {proof}
              {/* Just-posted celebration (confetti + View/Share), only on the freshly
                  pinned card — drawn last so it sits over the player. */}
              {celebration}
            </View>
          </TouchableOpacity>
          <TouchableOpacity style={styles.videoAudioBtn} onPress={songPlaysFor(item) ? onToggleSongMute : onToggleMuted}>
            <Ionicons name={(songPlaysFor(item) ? songMuted : videoMuted) ? 'volume-mute' : 'volume-high'} size={18} color="#fff" />
          </TouchableOpacity>
          {/* Hidden while the just-posted celebration is up — the song pill sits where
              the View/Share bar does and would otherwise cover it. It returns the moment
              a refresh clears the celebration. */}
          {!!item.song_id && !celebration && (
            <SongAttribution
              songId={item.song_id}
              title={item.song_title}
              artist={item.song_artist}
              artistId={item.song_artist_id}
              // The pill comes down ONLY where the rotating title is the song
              // credit — a music video with no song_title, or a film that also
              // credits a track, still needs the pill to name it at all.
              pulse={!!songTitle}
              active={isVisibleVideo}
              // Tapping the artwork continues the song from where the video is,
              // so the handoff is a change of surface rather than a restart. The
              // duration travels with it: it is what proves the two timelines
              // correspond before any position is believed. Called again at the
              // moment of the seek, hence the id check — this closure belongs to
              // the post that was tapped, not to whatever the cell holds now.
              getHostPlayback={() =>
                (videoPlaybackRef.current.postId === item.id ? videoPlaybackRef.current : null)}
            />
          )}
          {!celebration && <TaggedPeopleButton userIds={item.tagged_user_ids} style={hasProof ? styles.tagBtnOverlayRaised : styles.tagBtnOverlay} />}
        </View>
      )}

      {/* A film or a music video has two pieces of writing where every other
          post has one, so it gets the block that alternates between them (see
          RotatingCaption). With no name to alternate with, it falls back to the
          ordinary caption row like anything else. */}
      {rotatingTitle ? (
        rotatingCaption ? (
          <TranslatableText
            text={rotatingCaption}
            render={(s) => (
              <RotatingCaption
                key={item.id}
                title={rotatingTitle}
                caption={s}
                active={isVisibleVideo}
                tags={(item.community_tags ?? []).map((ct) => (
                  <CommunityTag key={ct.id} communityId={ct.id} hashtag={ct.hashtag} />
                ))}
              />
            )}
          />
        ) : (
          // TranslatableText returns null for empty text, which would drop the
          // title along with the absent (or voided) description.
          <RotatingCaption
            key={item.id}
            title={rotatingTitle}
            tags={(item.community_tags ?? []).map((ct) => (
              <CommunityTag key={ct.id} communityId={ct.id} hashtag={ct.hashtag} />
            ))}
          />
        )
      ) : (
        /* Caption + community hashtag on the SAME line (wrapping row): the tag
           sits right after the caption when it fits on one line and drops to the
           next line only when the caption itself wraps. The media above opens the
           post; the tag opens its community. */
        (!!item.caption || (item.community_tags?.length ?? 0) > 0) && !isAudioPost(item.type) && (
          <TranslatableText
            text={item.caption ?? ''}
            render={(s) => (
              <View style={styles.captionRow}>
                {!!s && <MentionText style={styles.caption} numberOfLines={3} text={s} />}
                {(item.community_tags ?? []).map((ct, i) => (
                  <CommunityTag key={ct.id} communityId={ct.id} hashtag={ct.hashtag} leading={i === 0 && !!s} />
                ))}
              </View>
            )}
          />
        )
      )}

      {/* Actions */}
      <View style={[styles.actions, { gap: actionRowGap }]}>
        <View style={styles.actionBtn}>
          <TouchableOpacity onPress={() => { selection(); popLike(); onLike(item); }} activeOpacity={0.6} hitSlop={8}>
            <Animated.View style={{ transform: [{ scale: likeScale }] }}>
              <Ionicons
                name={isLiked ? 'heart' : 'heart-outline'}
                size={23}
                color={isLiked ? colors.like : colors.textSecondary}
              />
            </Animated.View>
          </TouchableOpacity>
          {/* The COUNT (not the heart) opens the list of who engaged. */}
          {likeCount > 0 && !priv.hideLikes && (
            <TouchableOpacity onPress={() => onLikesPress(item)} activeOpacity={0.6} hitSlop={8}>
              <Text style={[styles.actionCount, { color: countColor }, isLiked && { color: colors.like }]} numberOfLines={1}>{formatCount(likeCount)}</Text>
            </TouchableOpacity>
          )}
        </View>

        {!priv.commentsDisabled && (
          <TouchableOpacity style={styles.actionBtn} onPress={() => onComments(item)} activeOpacity={0.6} hitSlop={8}>
            <Ionicons name="chatbubble-outline" size={22} color={colors.textSecondary} />
            {commentCount > 0 && <Text style={[styles.actionCount, { color: countColor }]} numberOfLines={1}>{formatCount(commentCount)}</Text>}
          </TouchableOpacity>
        )}

        <TouchableOpacity style={styles.actionBtn} onPress={() => { selection(); onSave(item); }} activeOpacity={0.6} hitSlop={8}>
          <Ionicons
            name={isSaved ? 'bookmark' : 'bookmark-outline'}
            size={22}
            color={isSaved ? colors.text : colors.textSecondary}
          />
          {saveCount > 0 && !priv.hideSaves && (
            <Text style={[styles.actionCount, { color: countColor }, isSaved && { color: colors.text }]} numberOfLines={1}>{formatCount(saveCount)}</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity style={[styles.actionBtn, styles.actionBtnRight]} onPress={() => onShare(item)} activeOpacity={0.6} hitSlop={8}>
          <Ionicons name="share-social-outline" size={22} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>
    </View>
  );
});

// ── The feed gate ────────────────────────────────────────────────────────────
// Instagram-style progressive unlock: only the first GATE_POSTS posts exist in
// the list until the gate has run the feed's optimization pass. TWO phases
// (owner design): background prep starts the moment the gate card is drawn
// (FlashList draws ahead, so this overlaps the user finishing post 3), and the
// visible ~3.5s loading dwell starts only when the user actually HITS the
// bottom bound. Everything below the gate literally does not render, mount, or
// buffer until unlock, so the opening posts settle with ZERO competition and
// the unlocked feed scrolls into pre-warmed content. Pull-to-refresh RE-GATES:
// fresh content gets a fresh pass every time.
const GATE_POSTS = 3;
// How many posts you scroll past before the people rail appears.
const PEOPLE_AFTER = 8;
// ── Feature promo cards ──────────────────────────────────────────────────────
// A small pool of "poster" cards — Shop, Badges, Ads, Spotlight, Premium — injected
// into two early feed slots to help people DISCOVER Laybell's features. Which two
// show, and in which slot, re-rolls every feed load (cold reopen + pull-to-refresh),
// so over a few sessions a user meets all of them without the feed ever carrying more
// than two at once. Each is a feed sentinel (like the old shop card) — not a post, not
// an ad — so they never touch the ad cadence.
//
// Slot A sits BEFORE the people rail (PEOPLE_AFTER) and the first feed ad (AD_FEED_GAP
// = 9 in lib/ads.ts); slot B is further down, only on feeds long enough to reach it.
const PROMO_SLOT_A = 5;
const PROMO_SLOT_B = 14;
const PROMO_KEYS = ['shop', 'badges', 'ads', 'spotlight', 'premium'] as const;
type PromoKey = typeof PROMO_KEYS[number];
// Stable sentinel rows (stable identity across memo recomputes), one per card. The
// `__promo` VALUE is the card key; it never collides with item.__spotlight (a
// spotlight-boosted POST — a different field entirely).
const PROMO_ROW: Record<PromoKey, Post> = {
  shop: { id: '__shop__', __promo: 'shop' } as unknown as Post,
  badges: { id: '__badges__', __promo: 'badges' } as unknown as Post,
  ads: { id: '__ads__', __promo: 'ads' } as unknown as Post,
  spotlight: { id: '__spotlight_card__', __promo: 'spotlight' } as unknown as Post,
  premium: { id: '__premium__', __promo: 'premium' } as unknown as Post,
};
// Look-and-feel per card (keys resolve through i18n). Shop keeps its own component; the
// rest render through the generic PromoCard. Badges = icy diamond blue, Ads = white /
// black mono, Spotlight = purple, Premium = red.
const PROMO_CARDS = {
  badges: { fill: ['#2563EB', '#22D3EE'] as const, icon: 'ribbon' as const, motifs: ['ribbon', 'star'] as const, titleKey: 'badgesCard.title', subKey: 'badgesCard.sub', ctaKey: 'badgesCard.cta' },
  ads: { mono: true as const, icon: 'megaphone' as const, motifs: ['megaphone', 'star'] as const, titleKey: 'adsCard.title', subKey: 'adsCard.sub', ctaKey: 'adsCard.cta' },
  spotlight: { fill: ['#7C3AED', '#A855F7'] as const, icon: 'sparkles' as const, motifs: ['sparkles', 'star'] as const, titleKey: 'spotlightCard.title', subKey: 'spotlightCard.sub', ctaKey: 'spotlightCard.cta' },
  premium: { fill: ['#DC2626', '#EF4444'] as const, icon: 'star' as const, motifs: ['star', 'sparkles'] as const, titleKey: 'premiumCard.title', subKey: 'premiumCard.sub', ctaKey: 'premiumCard.cta' },
};
// A deterministic shuffle of the pool by the session seed → the first two become this
// session's slot-A / slot-B cards. A new seed each load, so the pair rotates.
function pickPromos(seed: number): [PromoKey, PromoKey] {
  const pool = PROMO_KEYS.slice();
  let s = (seed >>> 0) || 1;
  for (let i = pool.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0;
    const j = s % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return [pool[0], pool[1]];
}
// Dwell AFTER the user reaches the bound. Pure pacing — the prefetch passes
// are fire-and-forget and never awaited, so shortening this only trims how
// long the warm-up gets to run (trimmed 5s → 3.5s for snappier unlock).
const FEED_GATE_BOUND_MS = 3500;

// A slim, quiet bound — just a small neutral spinner, no dead space.
function FeedGateCard({ onArm }: { onArm: () => void }) {
  const { colors } = useTheme();
  useEffect(() => { onArm(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={{ height: 64, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator size="small" color={colors.textSecondary} />
    </View>
  );
}

export default function HomeScreen() {
  const { show: showOptions } = usePostOptions();
  const { colors, mode } = useTheme();
  const { t } = useTranslation();
  const styles = useThemedStyles(makeStyles);
  const { share: openShare } = useShare();
  const linkGuard = useLinkGuard();
  const [posts, setPosts] = useState<Post[]>([]);
  // An edit saved on app/edit-post shows here at once (lib/postEdits).
  useEffect(() => subscribePostEdited((id, patch) => {
    setPosts((prev) => patchPostList(prev, id, patch));
    setPinnedPosts((prev) => patchPostList(prev, id, patch));
  }), []);
  // A post deleted on ANY surface (a viewer, the profile tab) drops out of the feed
  // here at once — from both the normal list and the just-posted pin — instead of
  // lingering as a ghost card until the next refresh (lib/postEdits).
  useEffect(() => subscribePostDeleted((id) => {
    setPosts((prev) => removeFromPostList(prev, id));
    setPinnedPosts((prev) => removeFromPostList(prev, id));
  }), []);
  // Which songs render as the square poster card: one in every three, counted
  // across the songs in the feed rather than across all posts, so the rhythm is
  // "every third song you meet" regardless of how much sits between them.
  //
  // Derived from the list instead of stamped onto the rows. The feed reshuffles
  // on every refresh and rows are added and removed in half a dozen places; a
  // flag written at build time would go stale in all of them, while this is
  // recomputed from whatever the list currently is. The FIRST of each three is
  // the square one, so a feed holding only one or two songs still shows the
  // format — picking the third would hide it entirely on a young app.
  const songSquareIds = useMemo(() => {
    const ids = new Set<string>();
    let n = 0;
    for (const p of posts) {
      if ((p as any).__ad || !isAudioPost(p.type)) continue;
      if (n % 3 === 0) ids.add(p.id);
      n++;
    }
    return ids;
  }, [posts]);
  // Background video uploads: optimistic cards render at the top of the feed while
  // the upload/encode runs (see PendingUploads), and completedTick pulls the real
  // row in once it lands.
  const { pending, completedTick, pinnedIds, clearPinned, clearDone, celebrateId, clearCelebrate, homeScrollTick } = useUploadQueue();
  const [pinnedPosts, setPinnedPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  // Social-proof bubbles (lib/socialProof): friends who liked/reposted a post,
  // which bubbles the viewer has swiped away, and which post ids we've already
  // looked up (so the feed doesn't re-query on every list change).
  const [proofByPost, setProofByPost] = useState<Map<string, PostProof>>(new Map());
  const [dismissedProof, setDismissedProof] = useState<Set<string>>(new Set());
  const proofFetched = useRef<Set<string>>(new Set());
  // The inline reply sheet opened by tapping a social-proof face (IG-style — stays
  // on the feed instead of opening the DM thread).
  const [replyProofTarget, setReplyProofTarget] = useState<ReplyTarget | null>(null);
  const [likedPosts, setLikedPosts] = useState<Set<string>>(new Set());
  const [seenPostIds, setSeenPostIds] = useState<Set<string>>(new Set());
  const affinityProfile = useRef<UserAffinityProfile>(EMPTY_PROFILE);
  // Live mirrors read by the song-queue builder / loader (see playFeedSong).
  const postsRef = useRef<Post[]>([]);
  // Bumped at the start of every fetchPosts; the deferred spotlight/ad "paint 2"
  // checks it's still the latest before writing, so a slow promoted-layer weave
  // can't clobber a newer fetch (pull-to-refresh / feed-mode switch mid-load).
  const fetchSeq = useRef(0);
  postsRef.current = posts;
  // Last session's first screen is up and the fresh feed hasn't replaced it yet
  // (lib/feedSnapshot), and whether the reader has started scrolling — which
  // decides whether the fresh feed replaces the saved one or continues below it.
  const snapshotShownRef = useRef(false);
  // Pending snapshot paint — cancelled the moment the fresh feed paints.
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedTouchedRef = useRef(false);
  useEffect(() => () => { if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current); }, []);

  // While a background upload's optimistic card is showing, hide the real DB row
  // with the same id so the two never appear together — the card hands off to the
  // row the moment the upload finishes and the card is removed.
  // Signature of just the pending postIds, so this Set — and everything derived
  // from it (feedData → the FlashList data) — changes identity ONLY when a post
  // enters/leaves the pending set, not on every upload-progress tick that
  // rewrites the `pending` array.
  const pendingIdsSig = pending.map((p) => p.postId).filter(Boolean).join(',');
  const pendingPostIds = useMemo(
    () => new Set(pendingIdsSig ? pendingIdsSig.split(',') : []),
    [pendingIdsSig],
  );
  // Freshly-finished posts are pinned to the very top (as real, fully-interactive
  // PostCards) until a manual refresh. Prefer the copy already in `posts` (freshest),
  // fall back to the separately-fetched one (covers feed modes that exclude own posts).
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const feedData = useMemo(() => {
    const pins = pinnedIds
      .map((id) => posts.find((p) => p.id === id) || pinnedPosts.find((p) => p.id === id))
      .filter(Boolean) as Post[];
    const rest = posts.filter((p) => !pinnedSet.has(p.id) && !pendingPostIds.has(p.id));
    // In-flight uploads ride at the very top as a real LIST ITEM. They used to
    // live in ListHeaderComponent, which FlashList v2 detaches natively when
    // it scrolls out — the same Fabric bug that made the stories tray vanish
    // on iOS. A header that starts at ZERO height and grows the moment an
    // upload begins is the worst case for it, and the symptom was brutal:
    // the composer said "Posted" and the feed showed nothing at all.
    const head = pending.length ? [{ id: '__pending', __pending: true } as unknown as Post] : [];
    // The stories tray is the first ROW of the feed, so it scrolls away with the
    // content instead of riding the floating header.
    //
    // A real list item, NOT ListHeaderComponent — that distinction is the whole
    // reason this is safe. FlashList v2 + Fabric detaches a list HEADER natively
    // when it scrolls out, and re-attaches it wrong: that is what produced the
    // squished ghost tray stuck over the tab bar, and why the tray was moved into
    // the header block in the first place. Rows are recycled, never detached,
    // which is exactly why in-flight uploads were moved out of the header too.
    const stories = [{ id: '__stories', __stories: true } as unknown as Post];
    return [...stories, ...head, ...pins, ...rest];
  }, [posts, pinnedPosts, pinnedIds, pinnedSet, pendingPostIds, pending.length]);
  // Live copy for the (stable) viewability callback below — it scans around the
  // viewport for upcoming videos to pre-warm without re-subscribing.
  const feedDataRef = useRef<Post[]>([]);
  feedDataRef.current = feedData;

  // Feed gate (see FeedGateCard): the list is capped at GATE_POSTS + the gate
  // sentinel until the pass has run. Pull-to-refresh re-gates (onRefresh).
  const [feedGateUnlocked, setFeedGateUnlocked] = useState(false);
  const feedGateUnlockedRef = useRef(false); feedGateUnlockedRef.current = feedGateUnlocked;
  const gateArmedRef = useRef(false);
  const gateUnlockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gatedFeedData = useMemo(() => {
    if (feedGateUnlocked || feedData.length <= GATE_POSTS + 1) return feedData;
    // +1 so the stories row does not consume one of the gate's posts.
    return [...feedData.slice(0, GATE_POSTS + 1), { id: '__feed_gate__', __gate: true } as unknown as Post];
  }, [feedData, feedGateUnlocked]);

  // People-to-follow rail, woven in after PEOPLE_AFTER real posts.
  //
  // Counted over POSTS, not over rows: the pending-upload header and the pinned
  // posts are rows too, and counting those would slide the rail up the feed on
  // exactly the days somebody has been posting. Eight is far enough in that
  // nobody meets it before they have seen the feed do its job, and near enough
  // that they meet it in the first sitting.
  //
  // Placed AFTER the gate slice deliberately — while the gate is up the list is
  // three posts long, and a discovery rail inside a three-post list is not
  // discovery, it is most of the screen.
  const peopleFeedData = useMemo(() => {
    if (!currentUserId || gatedFeedData.length <= PEOPLE_AFTER) return gatedFeedData;
    let posts = 0;
    for (let i = 0; i < gatedFeedData.length; i++) {
      const row = gatedFeedData[i] as any;
      if (row.__stories || row.__pending || row.__gate) continue;
      posts++;
      if (posts === PEOPLE_AFTER) {
        const out = gatedFeedData.slice();
        out.splice(i + 1, 0, { id: '__people__', __people: true } as unknown as Post);
        return out;
      }
    }
    return gatedFeedData;
  }, [gatedFeedData, currentUserId]);

  // Which two feature cards show this feed load, and where. A fresh seed each load
  // (cold reopen via the useState init, pull-to-refresh via setPromoSeed in onRefresh)
  // rotates the pair, so a user discovers every feature over a few sessions.
  const [promoSeed, setPromoSeed] = useState(() => (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0);
  const [promoA, promoB] = useMemo(() => pickPromos(promoSeed), [promoSeed]);
  // Inject this session's cards into slot A (always — after its post, or the last post
  // on a short feed, so a brand-new user still gets one) and slot B (only on a feed long
  // enough to reach it). Counts real posts only (skips every sentinel). Skipped while the
  // feed gate is locked — the gate card must stay the last row until the user arms it.
  const promoFeedData = useMemo(() => {
    if (peopleFeedData.some((r: any) => r.__gate)) return peopleFeedData;
    let posts = 0, idxA = -1, idxB = -1, lastPostIdx = -1;
    for (let i = 0; i < peopleFeedData.length; i++) {
      const row = peopleFeedData[i] as any;
      if (row.__stories || row.__pending || row.__people || row.__promo) continue;
      posts++;
      lastPostIdx = i;
      if (posts === PROMO_SLOT_A) idxA = i;
      if (posts === PROMO_SLOT_B) idxB = i;
    }
    if (lastPostIdx < 0) return peopleFeedData; // no real posts yet
    const out = peopleFeedData.slice();
    // Splice the LATER slot first so the earlier insert doesn't shift its index.
    if (idxB >= 0) out.splice(idxB + 1, 0, PROMO_ROW[promoB]);
    out.splice(idxA >= 0 ? idxA + 1 : lastPostIdx + 1, 0, PROMO_ROW[promoA]);
    return out;
  }, [peopleFeedData, promoA, promoB]);

  // Live mirrors for the geometry-based active-video resolver (below). It reads
  // these from refs so it can stay a stable, identity-constant callback while
  // still seeing the current data / header height / bottom inset.
  //
  // This MUST be the exact array FlashList renders (gatedFeedData + the people rail +
  // the shop card), because the resolver indexes it with FlashList's rendered indices
  // (getLayout(i) / computeVisibleIndices). Pointing it at a pre-sentinel array shifted
  // every post below an inserted row by one, so the video played one post off from the
  // one in focus.
  const renderedFeedDataRef = useRef<Post[]>([]);
  renderedFeedDataRef.current = promoFeedData;
  const lastVideoTokens = useRef<any[]>([]);       // most recent 40%-visible video tokens (geometry fallback)
  const headerHRef = useRef(140);                  // floating-header height (assigned once headerH is known)
  const bottomClearRef = useRef(68);               // tab bar + safe-area cover at the bottom of the band
  // The optimization pass: warm everything the next user actions will touch.
  const runFeedGatePrefetch = useCallback((deep: boolean) => {
    try {
      const upcoming = feedDataRef.current.slice(GATE_POSTS, GATE_POSTS + (deep ? 24 : 12)) as any[];
      const stills: string[] = [];
      let songWarms = 0;
      for (const p of upcoming) {
        const still = p.thumbnail_url || p.cover_url || (p.type === 'image' ? p.media_url : null);
        if (still) stills.push(still);
        const avatar = p.profiles?.avatar_url || p.avatar_url;
        if (avatar) stills.push(avatar);
        // Song URL resolution is the slow half of a song post's first play —
        // resolve the upcoming ones now (prefetchSong dedupes inflight).
        if (songPlaysFor(p) && songWarms < (deep ? 8 : 4)) { songWarms++; try { musicCtl.current.prefetchSong(p.song_id, null, ambientMixFor(p)); } catch {} }
      }
      // Warm the disk/memory image cache for every upcoming still + avatar so
      // post-gate scrolling decodes from cache instead of the network.
      if (stills.length) { try { ExpoImage.prefetch(stills); } catch {} }
    } catch {}
  }, []);
  // Phase A — the gate card mounted (drawn ahead as the user nears the bottom
  // of post 3): background work starts immediately, no dwell yet.
  const onGateArm = useCallback(() => {
    if (gateArmedRef.current) return;
    gateArmedRef.current = true;
    runFeedGatePrefetch(false);
  }, [runFeedGatePrefetch]);
  // Phase B — the user actually HIT the bound (gate card crossed the 60%
  // impression threshold): deeper pass + pre-create the ambient song player
  // (so a song tap never constructs a native player over a playing video),
  // then the deliberate ~3.5s dwell before unlock.
  const onGateBoundHit = useCallback(() => {
    if (feedGateUnlockedRef.current || gateUnlockTimer.current) return;
    runFeedGatePrefetch(true);
    try { musicCtl.current.warmSongPlayer(); } catch {}
    // Pre-buffer the first upcoming VIDEO's stream into the pool while the
    // gate dwells — this is the one moment bandwidth is guaranteed idle, so
    // scrolling past the gate lands on an already-loaded player (its FeedVideo
    // re-acquires the same entry by id and reveals instantly).
    try {
      const nextVid = (feedDataRef.current.slice(GATE_POSTS, GATE_POSTS + 8) as any[])
        .find((p) => !p.__ad && p.type === 'video' && p.media_url);
      if (nextVid) {
        // Acquire-then-release: the load keeps buffering in the (paused)
        // entry, but ownership returns to the pool immediately — the card's
        // own FeedVideo re-acquires the SAME loaded entry by uri later
        // (instant reveal), and an orphan owner can never pin the entry
        // against unloadIdle if the user never scrolls to it.
        const acq = acquireFeedPlayer(nextVid.id, nextVid.media_url, { loop: true, muted: true, timeUpdateSec: 0.25 }, () => {});
        if (acq) releaseFeedPlayer(nextVid.id, acq.player);
      }
    } catch {}
    gateUnlockTimer.current = setTimeout(() => {
      gateUnlockTimer.current = null;
      setFeedGateUnlocked(true);
    }, FEED_GATE_BOUND_MS);
  }, [runFeedGatePrefetch]);

  // Fetch the pinned posts' full rows (so a pin still shows even when the active feed
  // mode wouldn't include your own post).
  useEffect(() => {
    if (!pinnedIds.length) { setPinnedPosts([]); return; }
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('posts')
        .select(`*, profiles!posts_user_id_fkey (username, display_name, avatar_url, badge_tier, badge_show, profile_theme)`)
        .in('id', pinnedIds)
        // A pin never brings back a post you've since archived.
        .is('archived_at', null);
      if (!cancelled && data) setPinnedPosts(attachEngagementCountsAll(data as any[]) as Post[]);
    })();
    return () => { cancelled = true; };
  }, [pinnedIds]);

  // A background upload just landed (or finished encoding) — pull the fresh row in.
  useEffect(() => {
    if (completedTick > 0) fetchPosts(currentUserId || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completedTick]);

  // The just-posted confirmation was tapped — bring the pinned new post into view.
  const feedListRef = useRef<FlashListRef<Post>>(null);
  // The feed stops scrolling while a photo is being pinched. Without it the list
  // and the pinch fight for the same two fingers and the post slides out from
  // under the gesture. Stable identity so it never breaks PostCard's memo.
  const [zoomLock, setZoomLock] = useState(false);
  const onMediaZoom = useCallback((z: boolean) => setZoomLock(z), []);
  useEffect(() => {
    if (homeScrollTick > 0) feedListRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [homeScrollTick]);
  const followingRef = useRef<Set<string>>(new Set());
  // Current user's own profile (age/gender/location) for ad targeting. Kept in a
  // ref so fetchPosts can read it without re-running on every profile change.
  const { profile: myProfile } = useProfile();
  const viewerProfileRef = useRef(myProfile);
  viewerProfileRef.current = myProfile;
  // Narrow slices instead of the whole AudioContext: the feed only needs "which
  // track is active" + the mute flag, but the full subscription re-rendered it on
  // every buffering / ad / queue tick — i.e. continuously while anything played.
  // The controls carry no subscription at all. Bonus: renderPost's deps below now
  // hold a track ID (string) rather than the currentTrack OBJECT, so its identity
  // survives re-renders that merely re-created the track.
  const { id: playingTrackId, playing: isPlaying, play } = useNowPlaying();
  const videoMuted = useVideoMuted();
  const { playQueue, expand, toggleVideoMuted } = useAudioControls();
  const [savedPosts, setSavedPosts] = useState<Set<string>>(new Set());
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [playlistModalPostId, setPlaylistModalPostId] = useState<string | null>(null);
  // `item` rides along so a submitted comment on an ad can be counted as a tap.
  const [commentsFor, setCommentsFor] = useState<{ id: string; ownerId: string; item?: Post } | null>(null);
  const [playlistCount, setPlaylistCount] = useState(0);
  // visibleVideoId / warm set / play gate live in lib/feedVideo.ts (a per-card
  // subscription store), NOT React state here — as state they were renderPost
  // deps, so every viewability crossing and gate flip re-rendered every mounted
  // cell at exactly the frames where the finger lands. Cards subscribe to their
  // own booleans via useCardPlayback(id).
  // Ambient song (most-visible music post) is IMPERATIVE, not React state: as
  // state, every song-post crossing the 60% line re-rendered the HomeScreen
  // shell mid-scroll. These refs + syncAmbientSong() drive PostMusicContext
  // straight from the viewability handler — with this, a plain scroll causes
  // ZERO React state changes anywhere in the feed.
  const visibleMusicRef = useRef<{ id: string; songId: string; mix: AmbientMix } | null>(null);
  // Slideshow posts whose current video slide has its audio on — their attached
  // song pauses so it doesn't overlap the video. (Separate from the global mute.)
  const slideAudioIdsRef = useRef<Set<string>>(new Set());
  const ambientPlayingRef = useRef<string | null>(null);
  const syncAmbientSongRef = useRef<() => void>(() => {});
  const { refresh: refreshStories } = useStories();
  // Narrow hooks: actions never change identity; muted flips only on user taps.
  // (usePostMusic would re-render this whole screen on every activeId change —
  // i.e. per song-post crossing — including while covered by the reels modal.)
  const { playSong, stop: stopSong, toggleMuted: toggleSongMuted, prefetchSong, warmSongPlayer } = usePostMusicActions();
  const songMuted = usePostMusicMuted();
  const router = useRouter();
  // Reels/lives can't run inside a listen session — route the live entry through
  // the shared confirm-and-exit gate (a no-op when Listen mode is off).
  const { confirmLeaveListen } = useListenMode();

  // Only autoplay feed videos when this tab is focused — not while a swipe is
  // dragging the feed off-screen (saves rendering, matches "land first").
  // Focus is PUBLISHED to the playback store; the swipe flag feeds it directly
  // from PagerContext's module store (no HomeScreen re-render on swipes).
  const isFocused = useIsFocused();
  const isFocusedRef = useRef(isFocused);
  isFocusedRef.current = isFocused;
  useEffect(() => { setFeedFocused(isFocused); syncAmbientSongRef.current(); }, [isFocused]);
  // Account-switch remounts start the store from a clean slate, exactly like
  // the old fresh useState.
  useEffect(() => () => resetFeedVideo(), []);

  // ── Scroll gate ─────────────────────────────────────────────────────────────
  // Videos autoplay the moment they're on screen — EXCEPT while the feed is
  // actively moving at more than a gentle browse. During a fast OR MODERATE
  // scroll, mounting/tearing-down a native player per video and flipping which
  // one plays (worst when several videos sit close together) is what makes the
  // mid-speed range feel choppy — so the gate DEFERS the viewability snapshot
  // (no warm-set / visibleVideo churn, no play) until the scroll eases below
  // GATE_OUT, at which point the latest snapshot applies and the centered,
  // already-warmed video plays instantly. Only slow reading scrolls (under
  // GATE_OUT) keep playing live. Velocity is sampled per scroll event.
  const fastScrollRef = useRef(false);
  // True from finger-down until the scroll fully rests (drag end + momentum/idle).
  // Ambient-song application is parked while this is set: starting/stopping a
  // native audio player (audio-session work) mid-scroll stalls the UI thread —
  // the "1-in-3 swipes hitch, always on posts with Laybell music" symptom.
  const scrollingRef = useRef(false);
  // Finger physically DOWN — strictly narrower than scrollingRef, which stays
  // set through the momentum that follows the lift. checkScrollStop infers rest
  // from "no scroll events for 100ms", and a finger held still mid-drag looks
  // exactly like that, so this is what tells the two apart.
  const draggingRef = useRef(false);
  const scrollSample = useRef({ y: 0, t: 0 });
  // Tap-misread guard: a main-thread hiccup can delay gesture recognition so a
  // swipe's touch-down registers as a TAP on whatever sits under the finger
  // (the phantom "profile click" during a downward swipe). Navigation taps
  // within 130ms of live scroll MOVEMENT are swallowed — a resting feed never
  // blocks taps.
  const lastScrollMoveAt = useRef(0);
  // Which NEIGHBOR video holds the second pooled player, so a handoff lands on
  // a buffered player instead of a cold acquire. Chosen by PROXIMITY to the
  // focus line (below), and remembered here so the choice can be sticky.
  //
  // This replaced a last-scroll-direction flag, and the reason is the whole
  // bug: that flag flipped on any |dy|>2 sample, and every flip swapped which
  // neighbour was warm. The dropped card's FeedVideo unmounts the instant it
  // leaves the warm set (isVisibleVideo = active || warm), which releases its
  // pooled player; when the flag flips back it remounts behind a FRESH keyed
  // VideoView that must repaint before it reveals. That repaint is the poster
  // flash the owner filmed — the picture jumping to the t=0 frame mid-loop and
  // freezing for about a second.
  //
  // ⚠️ The obvious fix — delay the direction flip — was tried on 2026-08-11 and
  // reverted the same day. Lagging the FINGER by a fixed distance leaves the
  // warm side wrong at the moment of handoff, so up-scrolls landed on a cold
  // acquire: the incoming video sat on its poster while it loaded. Proximity is
  // not that. It is anchored to where the videos actually ARE, so a neighbour
  // becomes the warm pick a few hundred px before it can possibly become
  // active, and a 2px twitch moves both candidates equally and changes nothing.
  const warmPickRef = useRef<string | null>(null);
  const lastWarmSongRef = useRef<string | null>(null);   // song url already warmed for the neighbour
  const lastTapGuardY = useRef(0);
  const scrollStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (scrollStopTimer.current) clearTimeout(scrollStopTimer.current); }, []);

  // Latest values for the stable card callbacks below. Updating a ref (instead of
  // putting these in useCallback deps) lets the callbacks keep a constant identity
  // — so memoized PostCards don't re-render — while still acting on current state.
  const live = useRef({ currentUserId, likedPosts, savedPosts, playlistCount, router, play, playQueue, expand, toggleVideoMuted, toggleSongMuted, openShare, t, linkGuard });
  live.current = { currentUserId, likedPosts, savedPosts, playlistCount, router, play, playQueue, expand, toggleVideoMuted, toggleSongMuted, openShare, t, linkGuard };

  // Track which video is on-screen so it auto-plays while others pause.
  // FlatList requires these references to be stable across renders.
  // TWO viewability pairs. The 40% video pair is now only a TRIGGER + candidate
  // source: it fires the recompute (and seeds the fallback) whenever a video
  // enters/leaves, but the actual CHOICE of which video plays is made by
  // geometry (resolveActiveVideoByGeometry) — the post whose whole frame is on
  // screen. The 60% + 90ms pair keeps the original deliberate rule for
  // spotlight/ad impressions + ambient music (impression semantics unchanged).
  const pendingVideoViewables = useRef<any[] | null>(null);
  // ── Which video plays: WHOLE-FRAME detection (Instagram-style) ─────────────
  // A video takes over only once its ENTIRE frame is on screen, and whatever is
  // already playing keeps playing until then. Read straight from FlashList's
  // real layout geometry (getLayout / getAbsoluteLastScrollOffset /
  // computeVisibleIndices), NOT "the first video that's 40% visible".
  // Returns null (not a decision) when geometry isn't measured yet, so the
  // caller can fall back to the viewability heuristic.
  const resolveActiveVideoByGeometry = useRef((atRest: boolean): { activeId: string | null; activeItem: any; warmItem: any; warm: string[] } | null => {
    const list: any = feedListRef.current;
    if (!list?.getLayout || !list.computeVisibleIndices) return null;
    let scrollY: number; let winH: number; let padTop: number; let range: { startIndex: number; endIndex: number };
    try {
      scrollY = list.getAbsoluteLastScrollOffset?.() ?? 0;
      winH = list.getWindowSize?.().height ?? SCREEN_H;
      padTop = list.getFirstItemOffset?.() ?? headerHRef.current;
      range = list.computeVisibleIndices();
    } catch { return null; }
    if (!range || range.startIndex < 0) return null;
    const data = renderedFeedDataRef.current;
    // TWO COORDINATE SPACES, and they are not the same one. getLayout(i).y is
    // LAYOUT space — item 0 starts at 0, the content container's paddingTop
    // excluded — while getAbsoluteLastScrollOffset() is the RAW scroll offset,
    // which includes it. FlashList bridges them by adding firstItemOffset (see
    // its own StickyHeaders), and firstItemOffset IS our paddingTop: headerH.
    // Mixing them put the focus line a full header-height (~190px) too far down
    // the content, so the post BELOW the one being watched owned the line —
    // that single bug is both halves of the owner's report: the top video never
    // played (the second card owned the line at rest), and the next video took
    // over far too early on the way down.
    const viewTop = scrollY - padTop;                    // layout y at screen y = 0
    // The band the user actually SEES. The floating header covers its top —
    // minus the stories tray once that has collapsed. The header's scroll-away
    // glide is deliberately NOT subtracted: letting the band grow and shrink
    // with a chrome animation would flip a video in and out of "fully on
    // screen" from chrome motion alone.
    // The tray no longer collapses, so the header's height IS the top chrome —
    // there is no shrunken variant left to subtract.
    const topChrome = headerHRef.current;
    const bandTop = viewTop + topChrome;
    const bandBottom = viewTop + winH - bottomClearRef.current;
    const bandH = bandBottom - bandTop;
    const centerY = (bandTop + bandBottom) / 2;
    if (bandH <= 0) return null;

    const prev = getVisibleVideoId();
    let sawLayout = false;
    let prevSettled = false;   // what's playing is still wholly on screen
    let prevCardOnScreen = false;
    // The ITEM is carried alongside each candidate id, not just the id: the
    // caller needs the winning post's attached song to start it in the same
    // breath as the video (see syncSongToActiveVideo), and re-finding it
    // afterwards would mean a second scan every scroll frame.
    let prevItem: any = null;
    let settledItem: any = null;           // whole frame visible, nearest the focus line
    let settledDist = Infinity;
    let shownItem: any = null;             // most-complete frame, however incomplete
    let shownBest = 0;
    for (let i = range.startIndex; i <= range.endIndex; i++) {
      const L = list.getLayout(i);
      if (!L) continue;
      sawLayout = true;
      const it: any = data[i];
      if (!it) continue;
      // Sticky continuity is judged on the whole CARD, not on the frame: it has
      // to outlast the stretch between "this video's frame has slid off the
      // top" and "the next one's frame is finally all the way in". With posts
      // taller than half the band that stretch is real, and without card-level
      // stickiness the feed would go silent inside it.
      if (it.id === prev && L.y < bandBottom && L.y + L.height > bandTop) { prevCardOnScreen = true; prevItem = it; }
      if (!isPlayableVideoItem(it)) continue;
      const frameH = videoFrameH(it);
      if (frameH <= 0) continue;
      const top = L.y + CARD_HEADER_H;
      const bottom = top + frameH;
      const shown = Math.min(bottom, bandBottom) - Math.max(top, bandTop);
      if (shown <= 0) continue;
      // THE WHOLE FRAME IS ON SCREEN. A frame taller than the band never can
      // be, so for those this reads as "the band is full of it" — the same
      // question either way: is any more of this video showable than this?
      if (shown >= Math.min(frameH, bandH) - FRAME_SETTLE_SLACK) {
        if (it.id === prev) { prevSettled = true; prevItem = it; }
        const d = Math.abs((top + bottom) / 2 - centerY);
        if (d < settledDist) { settledDist = d; settledItem = it; }
      }
      const ratio = shown / Math.min(frameH, bandH);
      if (ratio > shownBest) { shownBest = ratio; shownItem = it; }
    }
    if (!sawLayout) return null; // layout not measured yet — let the caller fall back

    // Priority, in the order the eye works:
    //   1. still watching something whole  → don't touch it
    //   2. something else is now whole     → hand over (nearest the focus line)
    //   3. neither, but the outgoing card is still on screen → let it finish
    //   4. nothing to hold on to. AT REST that means a fling landed somewhere
    //      mid-post, so play whatever fills the screen most — silence would be
    //      the wrong answer. STILL MOVING, only a nearly-complete frame may cut
    //      in, which is just the few pixels of overlap between (2) and (3).
    const activeItem =
      prevSettled ? prevItem
      : settledItem ?? (
          prevCardOnScreen ? prevItem
          : (atRest || shownBest >= FRAME_NEAR_RATIO) ? shownItem
          : null
        );
    const activeId: string | null = activeItem ? activeItem.id : null;
    // STAGED pre-warm (unchanged budget): the active video + ONE neighbour hold
    // a pooled player; everything deeper stays a poster. Two concurrent streams
    // max, so the playing one never gets starved.
    //
    // The neighbour is whichever video is NEAREST the focus line, above or
    // below — not whichever side a scroll-direction flag points at. A flag
    // flips on a twitch, and every flip costs the dropped card its surface
    // (see warmPickRef for the full failure). Whichever way you scroll, the
    // video you are heading toward is the one closing on the line, so proximity
    // names the same neighbour a direction flag would, without the churn.
    const warm: string[] = [];
    if (activeId) warm.push(activeId);
    let nearest: any = null;
    let nearestD = Infinity;
    let heldItem: any = null;        // the neighbour we already warmed, if still a candidate
    let heldD = Infinity;
    const held = warmPickRef.current;
    for (let i = range.startIndex; i <= range.endIndex; i++) {
      const L = list.getLayout(i);
      if (!L) continue;
      const it: any = data[i];
      if (!it || it.__ad || it.type !== 'video' || !it.media_url || it.id === activeId) continue;
      const d = Math.abs((L.y + L.height / 2) - centerY);
      if (d < nearestD) { nearestD = d; nearest = it; }
      if (it.id === held) { heldD = d; heldItem = it; }
    }
    // STICKY by a margin. Two neighbours are exactly equidistant at one scroll
    // position, and without a margin a resting finger there would flip the warm
    // pick back and forth across it — the same churn, just relocated. The margin
    // is small next to the distance a video must still travel to become active,
    // so the incoming one is warm long before it is needed.
    let secondItem = nearest;
    if (heldItem && nearest && nearest.id !== held && nearestD > heldD - WARM_SWITCH_MARGIN) {
      secondItem = heldItem;
    }
    const second: string | null = secondItem ? secondItem.id : null;
    warmPickRef.current = second;
    if (second) warm.push(second);
    return { activeId, activeItem, warmItem: secondItem, warm };
  }).current;
  const applyVideoViewables = useRef((viewableItems: any[] | null, atRest: boolean) => {
    // Prefer precise geometry: the post whose whole frame is on screen.
    const byGeom = resolveActiveVideoByGeometry(atRest);
    if (byGeom) {
      setVisibleVideoId(byGeom.activeId);
      setWarmVideoIds(byGeom.warm);
      syncSongToActiveVideo(byGeom.activeItem);
      // Warm the NEXT video's SONG url, not just its stream. Its song now starts
      // on the same frame it takes over, so an unresolved url would put a
      // round trip of silence at exactly that moment. Fires once per neighbour
      // change, not per frame — resolveSongUrl caches, but a per-frame call
      // would still churn a promise 60× a second for nothing.
      const wSong = byGeom.warmItem && songPlaysFor(byGeom.warmItem) ? byGeom.warmItem.song_id : null;
      if (wSong && wSong !== lastWarmSongRef.current) {
        lastWarmSongRef.current = wSong;
        // With the mix: a mixed post's bytes are staged AT its part, so landing
        // on it needs no seek (that seek was the slow half of a video post).
        try { musicCtl.current.prefetchSong(wSong, null, ambientMixFor(byGeom.warmItem)); } catch {}
      }
      return;
    }
    // Fallback (geometry not measured yet — the first frames after mount / a
    // data swap): the topmost sufficiently-visible video, staged warm as before.
    const items = viewableItems ?? [];
    const firstVideo = items.find(v =>
      v.item?.type === 'video' ||
      (isSlideshow(v.item?.type) && Array.isArray(v.item?.slides) && v.item.slides.some((s: any) => s?.type === 'video'))
    );
    setVisibleVideoId(firstVideo ? firstVideo.item.id : null);
    const ids: string[] = [];
    if (firstVideo && !firstVideo.item.__ad && firstVideo.item.type === 'video' && firstVideo.item.media_url) {
      ids.push(firstVideo.item.id);
    }
    if (firstVideo) {
      const after = items
        .slice(items.indexOf(firstVideo) + 1)
        .find((v) => { const p = v.item; return p && !p.__ad && p.type === 'video' && p.media_url; });
      if (after) ids.push(after.item.id);
    }
    setWarmVideoIds(ids);
    // Same rule on the fallback path, or a data swap could leave the previous
    // post's song running under whatever this picked. Gated on
    // isPlayableVideoItem so it matches the geometry path exactly: that one can
    // never name an AD as the active video (ads own their own creative and are
    // excluded from the feed's gate), and this one must not either — otherwise
    // an ad landing here at mount would silence an ambient song the geometry
    // pass is about to keep.
    const fb = firstVideo?.item;
    syncSongToActiveVideo(fb && isPlayableVideoItem(fb) ? fb : null);
  }).current;
  const onVideoViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: any[] }) => {
    // Remember the latest viewable-video tokens: they seed the geometry fallback
    // and let the at-rest / gentle-scroll passes re-resolve without a fresh event.
    lastVideoTokens.current = viewableItems;
    // Gentle scrolls apply LIVE (Instagram-style — the video starts the moment
    // its frame is all the way in): with the pooled players, assignment is a
    // cheap async source swap, never a creation, so mid-gesture application is
    // safe. Only fast flings defer (no point churning sources mid-blur).
    if (fastScrollRef.current) { pendingVideoViewables.current = viewableItems; return; }
    pendingVideoViewables.current = null;
    applyVideoViewables(viewableItems, false);
  }).current;
  // Scroll reached rest: re-resolve against the FINAL scroll position (where the
  // finger landed) so the active video is exact. Geometry reads the live offset,
  // so this is correct even if no viewability event fired during a fling — and
  // it is the one pass allowed to settle on a partly-visible frame, because a
  // fling that lands mid-post has to play SOMETHING.
  function flushVideoAtRest() {
    const pending = pendingVideoViewables.current;
    pendingVideoViewables.current = null;
    applyVideoViewables(pending ?? lastVideoTokens.current, true);
  }
  // ── Which post's audio you hear ─────────────────────────────────────────────
  // THE RULE (owner, 2026-08-11): whichever video is playing, THAT post's audio
  // is what plays. Never a different post's. A song attached to a video post is
  // that video's audio — the video is muted and the ambient engine plays the
  // track over it (see lib/postSong) — so a song from any other post is a second
  // source over someone else's clip.
  //
  // The song therefore moves WITH the video, on the same scroll frame — one
  // operation that both drops the old post's song and starts the new post's.
  // Three earlier attempts got this wrong and each is worth knowing:
  //   • bc66744 (2026-07) — disqualified a video post's song unless
  //     `id === getVisibleVideoId()`. Treated UNKNOWN as CONFLICT, so a null or
  //     stale active id sent ordinary song-video posts silent and flappy.
  //   • 2026-08-11 #1 — same rule, firing only on a CONFIRMED conflict. Fixed
  //     the null case, but SELECTION still waited for rest while the video
  //     handoff applied live, so the song moved to a post whose video had not
  //     started: "the video stops playing and the music continues."
  //   • 2026-08-11 #2 — stop immediately, start at rest. No wrong song ever,
  //     but it left a hole: "a window that just produces silence."
  //
  // All three deferred to rest because of a comment saying application "tears
  // down + creates a NATIVE audio player" and stalls the UI thread mid-gesture.
  // THAT COMMENT IS STALE — it predates the current engine. PostMusicContext now
  // holds ONE persistent AudioPlayer: ensurePlayer() creates at most once ever
  // (warmSongPlayer pre-creates it at the feed gate), playSong is replace() +
  // play() on it, and stop() is pause-only. A handoff is a native source swap,
  // not a create, so there is nothing left to hide from the gesture.
  //
  // The rest-time picker below still exists and still guards — it owns the case
  // where NO video is playing (image posts with songs), and corrects anything
  // this live pass could not see.
  const syncSongToActiveVideo = useRef((activeItem: any) => {
    if (!activeItem) return;   // no video playing → the rest-time picker owns it
    const want = songPlaysFor(activeItem)
      ? { id: activeItem.id as string, songId: activeItem.song_id as string, mix: ambientMixFor(activeItem) }
      : null;                  // playing video has no song → nothing else may sound
    const cur = visibleMusicRef.current;
    if (cur?.id === want?.id && cur?.songId === want?.songId) return;  // already right
    visibleMusicRef.current = want;
    // Deliberately syncAmbientSong rather than a stop + a later start: its
    // PLAY-FIRST handoff lets playSong transfer ownership with zero native
    // churn when consecutive posts share one song, which a stop would destroy.
    syncAmbientSongRef.current();
  }).current;
  const applyMusicViewables = useRef((viewableItems: any[]) => {
    // The rest-time picker. A song may play only if no video is playing, or if
    // it belongs to the video that IS. Same rule as the live pass, so the two
    // always agree — this one just also covers image posts, which the live pass
    // (keyed off the active video) never sees.
    const activeVideo = getVisibleVideoId();
    const firstMusic = viewableItems.find((v) => {
      const it = v.item;
      if (!songPlaysFor(it)) return false;
      if (activeVideo && it.id !== activeVideo) return false;
      return true;
    });
    visibleMusicRef.current = firstMusic ? { id: firstMusic.item.id, songId: firstMusic.item.song_id, mix: ambientMixFor(firstMusic.item) } : null;
    syncAmbientSongRef.current();
  }).current;

  // ── Autoplay the just-pinned post ───────────────────────────────────────────
  // A freshly-finished upload is pinned to the top as a real card, but pinning is a
  // pure DATA change: FlashList fires no viewability pass, so the resolver never runs
  // and the post sits on its poster until a scroll. And the resolver prefers whatever
  // is nearest the viewport CENTRE — a tall vertical post fills the band and wins, but
  // a short HORIZONTAL frame pinned at the very top never does. So for the just-posted
  // post specifically, FORCE it active (its video AND its song) the moment it lays out,
  // as long as it is on screen. We decide exactly once, then hand control back to the
  // normal resolver — so this can't fight a scroll and never plays an off-screen post.
  useEffect(() => {
    if (!celebrateId) return;
    let attempts = 0;
    let decided = false;
    let timer: ReturnType<typeof setTimeout>;
    const tryForce = () => {
      attempts += 1;
      if (!decided && !fastScrollRef.current) {
        const data = renderedFeedDataRef.current;
        const idx = data.findIndex((p) => (p as any).id === celebrateId);
        const list: any = feedListRef.current;
        const item = idx >= 0 ? data[idx] : null;
        const L = item && list?.getLayout ? list.getLayout(idx) : null;
        if (item && L) {
          // Layout is measured — make the one decision.
          const scrollY = list.getAbsoluteLastScrollOffset?.() ?? 0;
          const padTop = list.getFirstItemOffset?.() ?? headerHRef.current;
          const winH = list.getWindowSize?.().height ?? SCREEN_H;
          const viewTop = scrollY - padTop;
          const onScreen = L.y + L.height > viewTop + 1 && L.y < viewTop + winH - 1;
          if (onScreen) {
            setVisibleVideoId(celebrateId);
            setWarmVideoIds([celebrateId]);
            syncSongToActiveVideo(item);
          }
          decided = true; // played (on screen) or deliberately skipped (off screen)
        }
      }
      if (!decided && attempts < 12) timer = setTimeout(tryForce, 150);
    };
    timer = setTimeout(tryForce, 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [celebrateId]);
  const pendingMusicViewables = useRef<any[] | null>(null);
  const onImpressionViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: any[] }) => {
    // This snapshot stays parked until the scroll RESTS. Note what that is and
    // is NOT for: it is the picker for posts with NO video playing (an image
    // post carrying a song), where nothing is racing it. A post whose VIDEO is
    // playing no longer waits — syncSongToActiveVideo moves its song on the
    // same frame as the video handoff.
    //
    // The old reason given here — "it tears down + creates a NATIVE audio
    // player" — was true of an earlier engine and is not true now (one
    // persistent player, playSong is replace() + play()). Three attempts to fix
    // the wrong-song bug failed by trusting it; see syncSongToActiveVideo.
    // The song URL is still prefetched during the approach so a start is instant.
    // The impression loop below stays live: it's cheap (in-memory dedupe +
    // fire-and-forget RPC) and impression semantics must not change.
    const firstMusic = viewableItems.find(v => songPlaysFor(v.item));
    if (firstMusic) musicCtl.current.prefetchSong(firstMusic.item.song_id, null, ambientMixFor(firstMusic.item));
    // ALWAYS park + (at rest) arm the deferred flush — a direct apply here
    // could fire a second player create moments after the rest-flush one
    // (this pair has minimumViewTime 90ms, so it can land just after rest).
    pendingMusicViewables.current = viewableItems;
    if (!scrollingRef.current && !fastScrollRef.current) armMusicFlush();
    // A spotlight card crossing the 60% visibility line counts as one
    // impression (deduped per campaign per session in lib/spotlight, owner
    // views never count).
    for (const v of viewableItems) {
      if (v.item?.__spotlight) recordSpotlightImpression(v.item, live.current.currentUserId);
      // A sponsored ad card crossing 60% visibility counts one impression
      // (deduped per campaign/placement/session + per-hour server-side).
      if (v.item?.__ad) recordAdImpression(v.item, 'feed', live.current.currentUserId);
      // The gate card crossing 60% = the user hit the bottom bound → start the
      // gate's visible dwell (phase B). Idempotent while the timer runs.
      if (v.item?.__gate) onGateBoundHit();
    }
    // Simple shop ads: a tapped-on preview stops the moment its card scrolls
    // out of view — sponsored audio must never trail behind the feed. (Host-
    // scoped stop: a different host owning the ambient player is untouched.)
    const adSongVisible = new Set<string>(
      viewableItems.filter((v) => v.item?.__ad && v.item?.song_url).map((v) => v.item.id as string),
    );
    for (const prevId of adSongViewableRef.current) {
      if (!adSongVisible.has(prevId)) { try { musicCtl.current.stopSong(prevId); } catch {} }
    }
    adSongViewableRef.current = adSongVisible;
  }).current;
  const adSongViewableRef = useRef<Set<string>>(new Set());
  const viewabilityConfigCallbackPairs = useRef([
    { viewabilityConfig: { itemVisiblePercentThreshold: 40, minimumViewTime: 0 }, onViewableItemsChanged: onVideoViewableItemsChanged },
    { viewabilityConfig: { itemVisiblePercentThreshold: 60, minimumViewTime: 90 }, onViewableItemsChanged: onImpressionViewableItemsChanged },
  ]).current;

  // Enter/exit fast-scroll mode. This now controls only whether we DEFER picking
  // a new centered video (source-swap churn control) — it no longer pauses the
  // video that's already playing (setFeedFastScrolling is a playback no-op now),
  // so the current video keeps running through the fling. Exiting flushes the
  // deferred snapshot so the landed video is resolved right away.
  const setFastScroll = (on: boolean) => {
    if (fastScrollRef.current === on) return;
    fastScrollRef.current = on;
    setFeedFastScrolling(on); // retained call; playback no-op (see lib/feedVideo)
    // BOTH video-SWITCHING and music snapshots stay parked until the scroll truly
    // RESTS (flushVideoAtRest / armMusicFlush) — picking/creating a NEW player
    // mid-motion is the frame freeze we avoid; the current one plays on.
  };
  // Ambient-song application runs ~150ms AFTER the scroll rests: the rest frame
  // already carries the landed video's play() and the list settle — spacing the
  // native audio create/session work out of that burst keeps taps at rest
  // responsive. Coalesced (re-armed by later at-rest snapshots), cancelled the
  // moment scrolling resumes.
  const musicFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelMusicFlush() {
    if (musicFlushTimer.current) { clearTimeout(musicFlushTimer.current); musicFlushTimer.current = null; }
  }
  function armMusicFlush() {
    cancelMusicFlush();
    musicFlushTimer.current = setTimeout(() => {
      musicFlushTimer.current = null;
      if (pendingMusicViewables.current) {
        const pendingMusic = pendingMusicViewables.current;
        pendingMusicViewables.current = null;
        applyMusicViewables(pendingMusic);
      }
    }, 150);
  }
  useEffect(() => () => cancelMusicFlush(), []);
  // dp per ms. GATE_IN ≈ 1.25 screens/s catches moderate scrolls (not just fast
  // flings) — that mid band was the choppy one; GATE_OUT ≈ 0.5 screens/s keeps
  // the gate engaged until the scroll has nearly stopped, so play resumes only
  // as you settle. The gap between them is hysteresis: a gentle reading scroll
  // (under GATE_OUT) never trips the gate and keeps videos playing live.
  // GATE_OUT is deliberately 0.4 (owner-tuned) — NOT higher. A 0.55 experiment
  // made playback unlock while the feed was still visibly moving: a medium
  // scroll oscillating across the narrowed 0.55↔1.0 band pause/play-churned
  // the visible video ("the video freezes sometimes"), and playing that early
  // also left too little buffered stream (stall a second in). Play near rest.
  const GATE_IN = 1.0, GATE_OUT = 0.4;
  const trackScrollVelocity = (y: number) => {
    // Live tracking during a gentle browse: re-resolve every scroll frame so
    // playback follows the finger like Instagram instead of only updating on
    // 40%-crossing events. Load-bearing for the whole-frame rule, not just a
    // nicety: the stretch of scroll where a frame is entirely on screen can be
    // only tens of pixels, and a viewability event can easily fire on either
    // side of it and never inside. Cheap — setVisibleVideoId/setWarmVideoIds
    // no-op when unchanged, and only the 1-2 affected video cards re-render.
    // Skipped during fast flings (the snapshot is applied at rest instead).
    if (!fastScrollRef.current) applyVideoViewables(lastVideoTokens.current, false);
    const t = Date.now();
    const { y: py, t: pt } = scrollSample.current;
    const dt = t - pt;
    // ≥12ms measurement windows: at scrollEventThrottle=1, coalesced 120Hz
    // events can measure dt as 1-4ms while carrying a full frame's dy —
    // apparent velocity inflated up to ~8x, which tripped GATE_IN mid
    // reading-scroll and pause/play-flickered the playing video. Small-dt
    // samples are NOT anchored (dy and dt accumulate into the next check).
    if (dt >= 0 && dt < 12) {
      if (!scrollStopTimer.current) scrollStopTimer.current = setTimeout(checkScrollStop, 100);
      return;
    }
    scrollSample.current = { y, t };
    if (dt > 0 && dt < 200) { // >200ms gap = a new gesture, not a velocity sample
      // (No scroll-DIRECTION tracking here any more. It existed only to choose
      // the pre-warmed neighbour, and that is now decided by proximity to the
      // focus line — see warmPickRef. The velocity gate below reads |dy| only,
      // so nothing else ever needed the sign.)
      const v = Math.abs(y - py) / dt;
      if (v >= GATE_IN) setFastScroll(true);
      else {
        // Deceleration below GATE_IN: assign the landed video NOW. With the
        // pooled players this is replaceAsync on a persistent player — loaded
        // off the UI thread, zero creation, zero freeze — so its HLS stream
        // buffers through the last stretch of momentum and play() at GATE_OUT
        // lands on a ready stream. (The old CREATE-while-decelerating version
        // froze frames; the pool is what makes this safe.)
        if (fastScrollRef.current && pendingVideoViewables.current) {
          const pendingV = pendingVideoViewables.current;
          pendingVideoViewables.current = null;
          // Resolved as a LANDING (atRest): a decelerating fling has to commit to
          // something so its stream is buffered before momentum ends — holding
          // out for a whole frame here would pause, then play, at the end of
          // every fling. flushVideoAtRest re-resolves at the true landing.
          applyVideoViewables(pendingV, true);
        }
        if (v <= GATE_OUT) setFastScroll(false);
      }
    }
    // A fling's final events can still be fast — clear soon after events stop.
    // LAZY: one pending timeout re-arms itself with the remainder instead of
    // being cleared + recreated on every scroll frame (same pattern as
    // lib/feedChrome — per-frame timer churn was part of the staticy feel).
    if (!scrollStopTimer.current) scrollStopTimer.current = setTimeout(checkScrollStop, 100);
  };
  function isScrollTap() {
    // scrollingRef covers the FREEZE case: during a main-thread stall no scroll
    // events flow, so the 130ms movement window alone can expire mid-freeze and
    // let the misread tap through. A scroll gesture that hasn't reached rest is
    // never a real navigation tap (iOS wouldn't deliver one to children anyway).
    return scrollingRef.current || Date.now() - lastScrollMoveAt.current < 130;
  }
  function checkScrollStop() {
    scrollStopTimer.current = null;
    const idle = Date.now() - scrollSample.current.t;
    // A FINGER HELD STILL is not rest. Rest is inferred from "no scroll events
    // for 100ms", and holding mid-drag — which people do constantly, mid-read —
    // produces exactly that silence while the gesture is still live. Declaring
    // rest there fired all three of the things rest is allowed to do, at the
    // worst possible moment:
    //   • armMusicFlush() creates/tears down a NATIVE audio player, and that
    //     audio-session work stalls the UI thread — under a live finger, which
    //     is the hitch scrollingRef exists to prevent in the first place;
    //   • scrollingRef=false drops the tap-misread guard mid-gesture (and after
    //     a 100ms hold the 130ms movement window has expired too, so nothing
    //     else is covering it);
    //   • flushVideoAtRest() resolves as a LANDING, which is the one pass
    //     allowed to settle on a partly-visible frame — the exact "next video
    //     starts too early" behaviour the whole-frame rule removed.
    // Keep waiting instead; the lift re-arms and rest lands then.
    if (draggingRef.current) { scrollStopTimer.current = setTimeout(checkScrollStop, 100); return; }
    // flush BEFORE un-gating: set the correct centered video first, THEN flip
    // canPlay true — otherwise the previously-visible id could play for a frame.
    if (idle >= 100) { flushVideoAtRest(); setFastScroll(false); scrollingRef.current = false; armMusicFlush(); return; }
    scrollStopTimer.current = setTimeout(checkScrollStop, 100 - idle);
  }
  const [feedMode, setFeedMode] = useState<'all' | 'following' | 'friends'>('all');
  const [menuOpen, setMenuOpen] = useState(false);
  // Measured height of the floating header — pads the feed underneath it and
  // sets how far it slides away when the reactive chrome hides.
  // Seeded with the header's real ~height (not 0): FlashList v2 keeps
  // maintainVisibleContentPosition ON by default, and a 0→140 paddingTop flip
  // after the first onLayout could be "compensated" away, leaving the first
  // posts under the floating header. onLayout still corrects the exact value.
  const [headerH, setHeaderH] = useState(140);
  headerHRef.current = headerH; // mirror for the geometry resolver's focus-line math
  // Stories tray: FIXED to the top of the feed, at its natural height, always.
  //
  // It used to collapse once you scrolled past the top — an animated height,
  // which cannot run on the native driver, driven from the scroll handler. Two
  // things made that glitchy in practice: the height change raced FlashList's
  // maintainVisibleContentPosition (which is why headerH had to be pinned to the
  // expanded height to stop the feed jumping), and a fling that crossed the
  // threshold twice fired the 200ms timing against itself.
  //
  // It bought very little: the tray rides the floating header, which already
  // slides away on scroll-down, so the row was leaving the screen regardless.
  // Removing the collapse removes the whole class of jump — nothing about the
  // feed's paddingTop changes any more, because nothing about the header's
  // height does.

  // Memoized so re-renders don't tear down + rebuild the native interpolation
  // node graph (inline it rebuilt on every commit — native-animated churn that
  // landed exactly at drag start). Created twice ever: mount + first onLayout.
  const headerSlideStyle = useMemo(() => ({
    transform: [{ translateY: feedChromeTop.interpolate({ inputRange: [0, 1], outputRange: [0, -(headerH || 140)] }) }],
  }), [headerH]);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // Tab bar (~68) + bottom safe area cover the bottom of the visible band — the
  // geometry resolver subtracts this so the focus line sits at the TRUE middle
  // of what the user sees, not the middle of the full (under-chrome) viewport.
  bottomClearRef.current = 68 + insets.bottom;
  // Stable list-container style so FlatList's PureComponent can bail on shell
  // re-renders (an inline array is a fresh identity every render).
  const feedGatedNow = !feedGateUnlocked && feedData.length > GATE_POSTS;
  const feedContentStyle = useMemo(
    () => [styles.feedContent, {
      paddingTop: headerH,
      // While the gate is the last item the feed ends RIGHT under the spinner
      // (just tab-bar clearance) — the full breathing-room padding only
      // belongs under a real end-of-feed.
      paddingBottom: feedGatedNow ? 68 + insets.bottom : 68 + insets.bottom + SPACING.xxl + 60,
    }],
    [styles, headerH, insets.bottom, feedGatedNow],
  );

  // Tapping the Home tab while ALREADY on Home scrolls the feed back to the
  // top (Instagram behavior) and brings the reactive chrome back.
  useEffect(() => {
    const unsub = (navigation as { addListener: (ev: string, cb: () => void) => () => void })
      .addListener('tabPress', () => {
        if ((navigation as { isFocused: () => boolean }).isFocused()) {
          feedListRef.current?.scrollToOffset({ offset: 0, animated: true });
          setFeedChromeHidden(false);
        }
      });
    return unsub;
  }, [navigation]);
  const [initialized, setInitialized] = useState(false);

  // The dropdown chevron is hidden until the logo is tapped, then fades back out
  // after 8s of no interaction.
  const chevronOpacity = useRef(new Animated.Value(0)).current;
  const chevronTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealChevron = useCallback(() => {
    if (chevronTimer.current) clearTimeout(chevronTimer.current);
    Animated.timing(chevronOpacity, { toValue: 1, duration: 150, useNativeDriver: true }).start();
    chevronTimer.current = setTimeout(() => {
      Animated.timing(chevronOpacity, { toValue: 0, duration: 600, useNativeDriver: true }).start();
    }, 8000);
  }, [chevronOpacity]);
  useEffect(() => () => { if (chevronTimer.current) clearTimeout(chevronTimer.current); }, []);

  // The wordmark settles from brand yellow to neutral once, and STAYS neutral.
  // It only reloads when the header tucks away, so the fade plays again each
  // time the header comes back — the flourish belongs to the header arriving,
  // not to a clock. Nothing pulses while you are reading.
  //
  // ⚠️ THIS IS AN OPACITY ANIMATION, NOT A COLOUR ONE, and that is the entire
  // reason it is safe to run here. Animating `color` cannot use the native
  // driver, and this header is mounted for as long as the user is on the feed —
  // an interpolation on the JS thread would be competing with the scroll for
  // exactly as long as anyone is scrolling.
  //
  // So two copies of the wordmark are stacked instead: an OPAQUE yellow one
  // underneath, and a neutral one on top whose opacity is animated. Because the
  // bottom copy is opaque, the composite is exactly
  //     alpha x neutral + (1 - alpha) x yellow
  // which is the colour interpolation, arrived at with a property the native
  // driver can carry. Nothing runs on the JS thread per frame.
  const logoFade = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotion();
  // Whether the wordmark is currently sitting neutral. Lives OUTSIDE the effect
  // so it survives the effect re-running on a focus change — which is the whole
  // reason a tab swipe no longer replays the fade.
  const logoSettled = useRef(false);
  useEffect(() => {
    if (reduceMotion) { logoFade.setValue(0); return; }
    // Leaving the tab HOLDS the current state rather than resetting it. Coming
    // back used to re-run the fade, which read as the logo flashing yellow every
    // time you swiped tabs. The fade belongs to the header returning, and
    // switching tabs is not that.
    if (!isFocused) { logoFade.setValue(logoSettled.current ? 1 : 0); return; }
    const settle = (animate: boolean) => {
      logoSettled.current = true;
      if (!animate) { logoFade.setValue(1); return; }
      logoFade.setValue(0);
      Animated.timing(logoFade, {
        toValue: 1, duration: 2200, easing: Easing.inOut(Easing.quad), useNativeDriver: true,
      }).start();
    };
    // Recharge to yellow WHILE the header is tucked away, over roughly the
    // 260ms the slide takes, so the reset happens behind the motion instead of
    // flicking back to yellow in the user's eye.
    const recharge = () => {
      logoSettled.current = false;
      Animated.timing(logoFade, {
        toValue: 0, duration: 220, easing: Easing.out(Easing.quad), useNativeDriver: true,
      }).start();
    };
    // Animate on arrival only if it is not already neutral — so the very first
    // view fades, and a return from another tab simply stays put.
    if (isFeedChromeTopHidden()) recharge(); else settle(!logoSettled.current);
    const off = onFeedChromeTop((hidden) => (hidden ? recharge() : settle(true)));
    return () => { off(); logoFade.stopAnimation(); };
  }, [reduceMotion, isFocused, logoFade]);

  useEffect(() => {
    if (initialized) fetchPosts(currentUserId || undefined, seenPostIds);
  }, [feedMode]);

  useEffect(() => {
    if (!currentUserId) return;
    // Channel name carries a per-mount suffix: supabase.channel() RETURNS the
    // existing instance for a repeated name, and calling .on() on an already-
    // subscribed channel throws ("cannot add postgres_changes callbacks ...
    // after subscribe()") — which crashed the app whenever a second HomeScreen
    // instance mounted (e.g. a duplicate (tabs) pushed by cross-modal
    // navigation). The filters below scope the events; the name is arbitrary.
    const channel = supabase
      .channel(`notif-badge-${currentUserId}-${Date.now().toString(36)}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${currentUserId}` },
        () => { setUnreadCount(prev => prev + 1); }
      )
      // Recompute (rather than +1) so the badge counts CONVERSATIONS, not
      // messages — a new message in an already-unread convo doesn't bump it.
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${currentUserId}` },
        () => { fetchUnreadMessages(currentUserId); }
      )
      // Group messages have a null receiver, so the filter above misses them.
      // No filter here (RLS only delivers messages I can see); recompute for
      // group messages from others (DMs have a null conversation_id).
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        (payload) => {
          const m = payload.new as { conversation_id?: string | null; sender_id?: string };
          if (m.conversation_id && m.sender_id !== currentUserId) fetchUnreadMessages(currentUserId);
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserId]);

  // Refresh the unread-message badge and playlist count whenever the feed
  // regains focus (these change on other screens).
  const fetchUnreadMessages = useCallback(async (userId: string) => {
    // Count CONVERSATIONS with unread content, not individual messages: distinct
    // DM senders with unread messages + group convos with unread content. So a
    // convo with 100 new messages counts as 1, and opening it (which marks it
    // read) clears its 1.
    const [{ data: dmRows }, groupUnread] = await Promise.all([
      supabase
        .from('messages')
        .select('sender_id')
        .eq('receiver_id', userId).eq('read', false),
      countGroupUnread(userId),
    ]);
    const dmConvos = new Set((dmRows ?? []).map((r: any) => r.sender_id)).size;
    setUnreadMessages(dmConvos + groupUnread);
  }, []);

  const fetchPlaylistCount = useCallback(async (userId: string) => {
    const { count } = await supabase
      .from('playlists')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);
    setPlaylistCount(count || 0);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (currentUserId) {
        fetchUnreadMessages(currentUserId);
        fetchPlaylistCount(currentUserId);
      }
    }, [currentUserId, fetchUnreadMessages, fetchPlaylistCount])
  );

  useEffect(() => {
    setup();
  }, []);

  // Home's first paint releases the other tabs' launch loads (lib/startupGate) —
  // a beat after it, so the feed's first frames don't share the JS thread.
  useEffect(() => {
    if (loading) return;
    const timer = setTimeout(markHomePainted, 300);
    return () => clearTimeout(timer);
  }, [loading]);

  // Auto-play the attached song of the most-visible music post while the feed is
  // focused; stop when it scrolls away or you leave the tab. A slideshow whose
  // current video slide has its audio on pauses its song so they don't overlap.
  // Imperative (see visibleMusicRef above): called from the viewability handler,
  // the focus effect, and onSlideAudioActive — never re-renders anything.
  const musicCtl = useRef({ playSong, stopSong, prefetchSong, warmSongPlayer });
  musicCtl.current = { playSong, stopSong, prefetchSong, warmSongPlayer };
  function syncAmbientSong() {
    const target = isFocusedRef.current ? visibleMusicRef.current : null;
    const want = target && !slideAudioIdsRef.current.has(target.id) ? target : null;
    if (want) {
      // PLAY-FIRST handoff: do NOT stop the old host before playSong —
      // playSong replaces the player internally, and when consecutive posts
      // share a song its fast-path transfers ownership with ZERO native churn.
      // (Calling stop first nulled the song ref and destroyed the player, so
      // that fast-path could never fire — every transition paid a full native
      // teardown + create.)
      if (ambientPlayingRef.current !== want.id) {
        musicCtl.current.playSong(want.id, want.songId, null, want.mix);
        ambientPlayingRef.current = want.id;
      }
    } else if (ambientPlayingRef.current) {
      musicCtl.current.stopSong(ambientPlayingRef.current);
      ambientPlayingRef.current = null;
    }
  }
  syncAmbientSongRef.current = syncAmbientSong;
  // Feed unmount (account switch): stop whatever ambient song is playing.
  useEffect(() => () => { if (ambientPlayingRef.current) musicCtl.current.stopSong(ambientPlayingRef.current); }, []);

  async function setup() {
    // The session is already on the phone. getUser() first asks Supabase's auth
    // server to confirm it — a network round trip in front of everything else on a
    // cold start. The feed only needs the id, and the server still checks the token
    // on every request it answers.
    const { data: { session } } = await supabase.auth.getSession();
    const userId = session?.user?.id ?? null;
    if (userId) setCurrentUserId(userId);

    // Last session's first screen (lib/feedSnapshot) — but only if the fresh
    // feed is going to be SLOW.
    //
    // The feed's oldest rule is that it paints once, already in its final order,
    // because a post seen moving after it lands reads as broken (see the single
    // arranged paint in fetchPosts). A snapshot painted the instant it loads
    // breaks that rule on every fast start: the reader gets last session's order
    // for a moment and then watches today's order replace it.
    //
    // So it is a RACE. The fresh feed usually wins on a normal connection and
    // the snapshot is never seen at all; when the network is slow enough that
    // the alternative is a skeleton, the snapshot paints — and from then on
    // nothing already on screen is allowed to move (see the merge below).
    if (userId) {
      const snapPromise = loadFeedSnapshot<Post>(userId);
      snapshotTimerRef.current = setTimeout(async () => {
        const snap = await snapPromise;
        if (!snap || fetchSeq.current !== 0 || postsRef.current.length > 0) return;
        snapshotShownRef.current = true;
        setLikedPosts(new Set(snap.liked));
        setSavedPosts(new Set(snap.saved));
        setPosts(snap.posts);
        setLoading(false);
      }, SNAPSHOT_AFTER_MS);
    }

    // The seen list and the taste profile load alongside the feed request instead
    // of in front of it; scoring waits for all of them.
    const seenP = loadSeenPostIds();
    const profileP = userId
      ? loadAffinityProfileFast(userId, (fresh) => { affinityProfile.current = fresh; })
      : Promise.resolve(EMPTY_PROFILE);
    seenP.then(setSeenPostIds);
    profileP.then((p) => { affinityProfile.current = p; }).catch(() => {});

    await Promise.all([
      fetchPosts(userId ?? undefined, seenP, profileP),
      userId
        ? supabase.from('notifications').select('*', { count: 'exact', head: true })
            .eq('user_id', userId).eq('read', false)
            .then(({ count }) => setUnreadCount(count || 0))
        : Promise.resolve(),
    ]);
    setInitialized(true);
  }

  async function fetchPosts(
    userId?: string,
    seenIn: Set<string> | Promise<Set<string>> = seenPostIds,
    profileIn?: Promise<UserAffinityProfile>,
  ) {
    // Own this fetch — the deferred promoted-layer paint below only writes while
    // it's still the latest fetch (a newer pull-to-refresh / mode switch bumps it).
    const seq = ++fetchSeq.current;
    let query = supabase
      .from('posts')
      .select(`
        *,
        profiles!posts_user_id_fkey (username, display_name, avatar_url, badge_tier, badge_show, profile_theme)
      `)
      // Your own scheduled posts wait on the Scheduled screen, not in feeds.
      .is('publish_at', null)
      .order('created_at', { ascending: false })
      // Wide candidate POOL (not the shown count) — arrangeFeed weighted-samples a
      // different arrangement from it each refresh, so pulling to refresh yields a
      // genuinely different feed the way current Instagram does. The ceiling is how
      // many posts actually exist; with a small pool "different" is naturally limited.
      .limit(POOL_SIZE);

    // Fetch the following list for every mode:
    //   • following mode  – needed to filter posts
    //   • friends mode    – combined with my followers to find mutual follows
    //   • discovery mode  – needed to apply the follow-boost multiplier
    // Following / Friends filter the query by it, so there it has to land first. The
    // default feed only uses it in scoring, so there it rides along with the posts
    // request instead of holding it back a round trip.
    const followsPromise: Promise<any[] | null> = userId
      ? Promise.resolve(supabase.from('follows').select('following_id').eq('follower_id', userId))
          .then(({ data }) => (data as any[] | null) ?? null)
      : Promise.resolve(null);
    let followingData: any[] | null = null;

    if (feedMode === 'following') {
      followingData = await followsPromise;
      const followingIds = followingData?.map((f: any) => f.following_id) ?? [];
      if (followingIds.length === 0) {
        setPosts([]); setLoading(false); setRefreshing(false); return;
      }
      query = query.in('user_id', followingIds);
    } else if (feedMode === 'friends') {
      followingData = await followsPromise;
      // Friends = mutual follows: people I follow who also follow me.
      const iFollow = new Set(followingData?.map((f: any) => f.following_id) ?? []);
      const { data: followers } = userId
        ? await supabase.from('follows').select('follower_id').eq('following_id', userId)
        : { data: null };
      const friendIds = (followers ?? [])
        .map((f: any) => f.follower_id)
        .filter((id: string) => iFollow.has(id));
      if (friendIds.length === 0) {
        setPosts([]); setLoading(false); setRefreshing(false); return;
      }
      query = query.in('user_id', friendIds);
    } else {
      query = query.eq('is_public', true);
    }

    // CORE requests go out NOW, before anything below waits on anything (the try
    // block says why each one is here). The catch only marks the promise handled
    // while the lines below await other things; the real handling is the await.
    const corePromise = Promise.all([
      query,
      userId ? supabase.from('likes').select('post_id').eq('user_id', userId) : Promise.resolve({ data: null }),
      userId ? supabase.from('saves').select('post_id').eq('user_id', userId) : Promise.resolve({ data: null }),
      userId ? fetchBlockedIds() : Promise.resolve(new Set<string>()),
      fetchGirlSpaceCommunityIds(),
      followsPromise,
    ]);
    corePromise.catch(() => {});

    // The taste profile. On a cold start it comes from the phone's cache
    // (feedScorer.loadAffinityProfileFast) — milliseconds, not round trips.
    const profile = await Promise.resolve(profileIn ?? affinityProfile.current)
      .catch(() => affinityProfile.current);

    // Viewer context for ad targeting (own profile demographics + taste affinity).
    const adViewer: AdViewer = {
      id: userId ?? null,
      profile: viewerProfileRef.current ? {
        age: (viewerProfileRef.current as any).age,
        gender: (viewerProfileRef.current as any).gender,
        latitude: (viewerProfileRef.current as any).latitude,
        longitude: (viewerProfileRef.current as any).longitude,
      } : null,
      affinity: profile,
    };

    // Kick the promoted layer (spotlights + ads) off NOW, in parallel with the
    // core posts fetch below — NOT after it. This is what keeps the single
    // arranged paint fast: by the time the posts come back and are scored +
    // arranged, this is almost always already resolved, so weaving it in adds
    // no perceptible wait. Only 'all' mode shows promoted content. Resolves to
    // null on any failure OR if it runs past PROMOTED_BUDGET_MS, so a slow ad /
    // spotlight backend degrades to the organic order instead of stalling the
    // paint. (.catch here so the timeout rejection is handled the moment it
    // fires, not whenever we get around to awaiting it.)
    const promotedPromise: Promise<[any[], any[]] | null> = feedMode === 'all'
      ? withTimeout(Promise.all([fetchFeedSpotlights(), fetchFeedAds(adViewer)]), PROMOTED_BUDGET_MS)
          .catch(() => null)
      : Promise.resolve(null);

    // Everything below awaits the network / AsyncStorage. Wrap it so (a) the
    // skeleton always clears for the LATEST fetch even if a query throws, and
    // (b) a failed promoted-layer fetch degrades to the organic feed (already
    // painted) instead of blanking it.
    try {
      // CORE fetch — the minimum to rank + paint ORGANIC content. The promoted
      // layer (spotlights + ads) is deferred to PAINT 2 below: rankSpotlight does
      // per-campaign AsyncStorage reads and ad targeting runs its own pass, so
      // keeping them off the critical path lets the first screen of real posts
      // replace the skeleton as soon as the posts query returns.
      const [{ data }, { data: likesData }, { data: savesData }, blockedIds, girlSpaceIds, followsData] = await corePromise;
      // The default feed's follow list rode along with the core requests.
      if (feedMode === 'all') followingData = followsData;
      const seen = await seenIn;

      const likedNow = likesData ? new Set<string>(likesData.map((l: any) => l.post_id)) : null;
      const savedNow = savesData ? new Set<string>(savesData.map((s: any) => s.post_id)) : null;
      if (likedNow) setLikedPosts(likedNow);
      if (savedNow) setSavedPosts(savedNow);
      if (!data) return; // finally clears loading/refreshing

      // Girl space: feminine-tagged community posts are softly down-ranked for men
      // who don't already engage with the creator (see lib/feedScorer scorePost).
      const scoreOpts: ScoreOpts = { viewerGender: (viewerProfileRef.current as any)?.gender ?? null, girlSpaceIds };
      const followingSet = new Set<string>(followingData?.map((f: any) => f.following_id) ?? []);
      followingRef.current = followingSet;

      // Hide archived posts (owner-only, archived_at set) and blocked users' posts
      // before ranking. archived_at is absent pre-migration — a harmless no-op.
      const visible = attachEngagementCountsAll(data as any[]).filter(
        (p) => !p.archived_at && !blockedIds.has(p.user_id)
      );

      // Deterministic recency × engagement × personalization score (see scorePost).
      // This exact score anchors spotlight placement below, so it stays stable.
      const now = Date.now();
      const scoredPairs = visible.map((p) => ({
        item: p,
        score: scorePost(p, profile, followingSet, seen, now, scoreOpts),
      }));
      // Instagram-style arrangement (see lib/feedScorer.arrangeFeed): a fresh
      // weighted-random draw from the whole pool, tilted toward higher scores and
      // spread by author, so every refresh is a genuinely different arrangement.
      // Computed ONCE and reused by BOTH paints so the order never reshuffles
      // between them; anchors below stay on the deterministic scoredPairs.
      const orderedPairs = arrangeFeed(scoredPairs);

      // A newer fetch (pull-to-refresh / mode switch) superseded us — let it own
      // the screen. Bailing here seq-guards the paint AND the seen-record below.
      if (fetchSeq.current !== seq) return;

      // The organic arrangement — the jittered, author-spread arrangeFeed draw.
      // This is the SINGLE order the feed paints in; the promoted layer is woven
      // into it BELOW *before* the first paint, so the feed appears already in
      // its final order and no post is ever seen jumping after it lands.
      const organicList = orderedPairs.map((p) => p.item);

      // Following / Friends keep their strict "people you chose" guarantee — no
      // spotlights or ads. Paint the organic order once, record seen, stop.
      if (feedMode !== 'all') {
        snapshotShownRef.current = false;
        setPosts(organicList);
        setLoading(false);
        setRefreshing(false);
        recordSeenPostIds(visible.map((p: any) => p.id));
        return;
      }

      // ── Single arranged paint ──────────────────────────────────────────────
      // Weave the promoted layer (spotlights + ads) into the organic order and
      // paint ONCE, so promoted cards are already in place before the skeleton
      // clears and the feed never visibly reshuffles. promotedPromise was started
      // in parallel with the core fetch above, so it's almost always already
      // resolved here — weaving costs no extra wait. null = slow/failed fetch:
      // keep the organic order (no promoted cards this load) and paint now.
      let woven: Post[] = organicList;
      let spotPostIds = new Set<string>();
      const promoted = await promotedPromise;
      if (promoted) try {
        const [spotItems, adItems] = promoted;

        // The spotlight anchor is the feed's best organic score WITHOUT the seen-
        // penalty (matches the spotlights' own penalty-free scoring) AND without the
        // variety jitter, so spotlight SCORING stays stable; final placement can
        // still drift a slot or two per refresh as it competes with jittered posts.
        const neverSeen = new Set<string>();
        const topScore = visible.reduce(
          (m: number, p: any) => Math.max(m, scorePost(p, profile, followingSet, neverSeen, now)),
          0,
        );
        // Spotlights rank INTO the feed: a regular-post score × a decaying multiplier
        // (see lib/spotlight). Default 3rd slot; mergeSpotlights guarantees ≥6 posts
        // between any two, and skips the seen-penalty + seen-set write (bought reach
        // must not decay like scored reach).
        const spots = spotItems.filter((s) => !blockedIds.has(s.user_id));
        spotPostIds = new Set(spots.map((s) => s.id));
        // Anchors live in the deduped space mergeSpotlights ranks in (spotlights'
        // own organic copies are removed there), from the DETERMINISTIC scores.
        const anchorPairs = scoredPairs.filter((p) => !spotPostIds.has(p.item.id));
        const sortedOrg = [...anchorPairs].sort((a, b) => b.score - a.score);
        const anchors = {
          top: sortedOrg[0]?.score ?? 0,
          second: sortedOrg[1]?.score ?? sortedOrg[0]?.score ?? 0,
          third: sortedOrg[2]?.score ?? 0,
          avg: anchorPairs.length
            ? anchorPairs.reduce((s, x) => s + x.score, 0) / anchorPairs.length
            : 0,
          count: anchorPairs.length,
        };
        // How strongly THIS viewer's tastes match a spotlighted post (0..1).
        const affinityFor = (p: any) => Math.max(
          profile.creatorScores[p.user_id] ?? 0,
          (profile.genreScores[p.genre ?? ''] ?? 0) * 0.8,
          (profile.typeScores[p.type] ?? 0) * 0.6,
          followingSet.has(p.user_id) ? 0.6 : 0,
        );
        // A spotlight buys a fresh shot at reach — score its base as if created when
        // the campaign started so recency-decay doesn't bury an older promoted post.
        const freshForSpotlight = (p: any) => ({ ...p, created_at: p.__spotlight?.startsAt ?? p.created_at });
        const spotPairs = await Promise.all(spots.map(async (s) => ({
          item: s,
          score: await rankSpotlight({
            campaignId: s.__spotlight?.campaignId ?? s.id,
            organicPf: scorePost(freshForSpotlight(s), profile, followingSet, neverSeen, now),
            topPf: topScore,
            anchors,
            startsAt: s.__spotlight?.startsAt ?? null,
            weight: s.__spotlight?.weight ?? 1,
            now,
            affinity: affinityFor(s),
            viewerId: userId ?? null,
          }),
        })));
        // Merge spotlights into the jittered organic order, then inject ads via
        // the pure spacing pass. injectFeedAds no-ops when there are no ads.
        const merged = mergeSpotlights(orderedPairs, spotPairs);
        const adsForFeed = (adItems as any[]).filter((a) => a.user_id !== userId && !blockedIds.has(a.user_id));
        woven = injectFeedAds(merged, adsForFeed);
      } catch {
        // Weaving failed (e.g. a spotlight-ranking read threw) — fall back to the
        // organic order so the paint still happens; never blank the feed.
        woven = organicList;
        spotPostIds = new Set<string>();
      }

      // A newer fetch may have started while we built the promoted layer.
      if (fetchSeq.current !== seq) return;
      // The snapshot lost the race and is on screen (lib/feedSnapshot). Whatever
      // is up STAYS where it is and the fresh feed continues below it
      // (lib/feedMerge) — scrolled or not. Replacing it would reorder posts the
      // reader is looking at, which is the one thing this feed does not do.
      //
      // It cannot ossify: what gets SAVED below is the fresh order's head, never
      // this merged view, so tomorrow opens on today's feed.
      const replacingSnapshot = snapshotShownRef.current;
      snapshotShownRef.current = false;
      if (snapshotTimerRef.current) { clearTimeout(snapshotTimerRef.current); snapshotTimerRef.current = null; }
      setPosts(replacingSnapshot ? mergeFreshBelow(postsRef.current, woven) : woven);
      setLoading(false);
      setRefreshing(false);
      if (userId) saveFeedSnapshot(userId, organicList, likedNow, savedNow);
      // Persist shown IDs (spotlights excluded) so they deprioritise next session.
      recordSeenPostIds(visible.filter((p: any) => !spotPostIds.has(p.id)).map((p: any) => p.id));
    } finally {
      // Backstop: whatever happened above (including a thrown query), never leave
      // the LATEST fetch's skeleton spinning.
      if (fetchSeq.current === seq) { setLoading(false); setRefreshing(false); }
    }
  }

  // Stable card callbacks — identity never changes (empty deps + the `live` ref),
  // so memoized PostCards only re-render when their own props change.
  const onLike = useCallback(async (item: Post) => {
    const { currentUserId: uid, likedPosts: liked } = live.current;
    if (!uid) return;
    const isLiked = liked.has(item.id);
    setLikedPosts(prev => {
      const next = new Set(prev);
      isLiked ? next.delete(item.id) : next.add(item.id);
      return next;
    });
    setPosts(prev => prev.map(post => {
      if (post.id !== item.id) return post;
      const c = post.likes[0]?.count || 0;
      return { ...post, likes: [{ count: isLiked ? c - 1 : c + 1 }] };
    }));
    if (isLiked) {
      await supabase.from('likes').delete().eq('user_id', uid).eq('post_id', item.id);
    } else {
      await supabase.from('likes').insert({ user_id: uid, post_id: item.id });
      bumpBadge('likes');
      if (item.__spotlight) recordSpotlightTap(item, 'like', uid);
      if (item.user_id !== uid) {
        createNotification({ userId: item.user_id, actorId: uid, type: 'like', postId: item.id });
      }
    }
  }, []);

  const onSave = useCallback(async (item: Post) => {
    const { currentUserId: uid, savedPosts: saved, playlistCount: plCount } = live.current;
    if (!uid) return;
    const wasSaved = saved.has(item.id);
    setSavedPosts(prev => {
      const next = new Set(prev);
      wasSaved ? next.delete(item.id) : next.add(item.id);
      return next;
    });
    setPosts(prev => prev.map(p => {
      if (p.id !== item.id) return p;
      const c = p.save_count || 0;
      return { ...p, save_count: wasSaved ? Math.max(c - 1, 0) : c + 1 };
    }));
    if (wasSaved) {
      await supabase.from('saves').delete().eq('user_id', uid).eq('post_id', item.id);
    } else {
      await supabase.from('saves').insert({ user_id: uid, post_id: item.id });
      if (item.__spotlight) recordSpotlightTap(item, 'save', uid);
      // Audio: if the user has playlists, offer to add the just-saved track to one.
      if (item.type === 'audio' && plCount > 0) setPlaylistModalPostId(item.id);
    }
  }, []);

  const onShare = useCallback((item: Post) => {
    if (item.__spotlight) recordSpotlightTap(item, 'share', live.current.currentUserId);
    live.current.openShare({
      postId: item.id,
      caption: item.caption,
      username: item.profiles?.username,
      type: item.type,
      mediaUrl: item.media_url,
      cover: item.cover_url ?? item.thumbnail_url ?? (item.type === 'image' ? item.media_url : null),
    });
  }, []);

  // isSwipeTap guards: a tab swipe gliding over the feed must not open
  // posts/reels/profiles (the swipe's touch can read as a tap on a card).
  const onProfile = useCallback((item: Post) => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push(`/profile/${item.user_id}`); }, []);
  // By id rather than by post: a song's CREDITED collaborator is not the poster,
  // so onProfile (which reads item.user_id) would send you to the wrong person.
  const onProfileId = useCallback((id: string) => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push(`/profile/${id}`); }, []);
  // The feed's shop card → open the marketplace. Guarded like the other taps so a tab
  // swipe gliding over the card can't open it.
  const onShopPress = useCallback(() => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push('/shop'); }, []);
  const onBadgesPress = useCallback(() => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push('/badges'); }, []);
  const onAdsPress = useCallback(() => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push('/ad-manager'); }, []);
  const onSpotlightPress = useCallback(() => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push('/spotlight'); }, []);
  const onPremiumPress = useCallback(() => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push('/premium'); }, []);
  const onOpenPost = useCallback((item: Post, src?: SourceRect, index?: number) => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push({ pathname: '/post/[id]', params: { id: item.id, post: JSON.stringify(item), ...(src ? { src: JSON.stringify(src) } : {}), ...(index != null ? { index: String(index) } : {}) } }); }, []);
  const onOpenReel = useCallback((item: Post, src?: SourceRect) => { if (isSwipeTap() || isScrollTap()) return; live.current.router.push({ pathname: '/reel/[id]', params: { id: item.id, post: JSON.stringify(item), ...(src ? { src: JSON.stringify(src) } : {}) } }); }, []);
  // The spotlight tap is NOT recorded here — opening the sheet to read isn't
  // an engagement. It's counted in the sheet's onPosted, on actual submission.
  const onComments = useCallback((item: Post) => {
    if (isScrollTap()) return;
    setCommentsFor({ id: item.id, ownerId: item.user_id, item });
  }, []);
  // Tap the like COUNT → who liked / reposted / saved this post.
  const onLikesPress = useCallback((item: Post) => {
    if (isScrollTap()) return;
    router.push(`/post-engagement/${item.id}`);
  }, [router]);
  // Track which slideshows have their video audio on (ref + imperative sync —
  // never renders; idempotent so a repeated report is a no-op).
  const onSlideAudioActive = useCallback((item: Post, on: boolean) => {
    const set = slideAudioIdsRef.current;
    if (on === set.has(item.id)) return;
    if (on) set.add(item.id); else set.delete(item.id);
    syncAmbientSongRef.current();
  }, []);

  // Playing a song from the feed queues ALL the feed's songs in relevance order
  // (they're already scored), so "next" moves to the next most relevant song even
  // for ones not yet scrolled into view. A loader pulls MORE ranked songs when the
  // queue runs low, so next / auto-advance never dead-end.
  const songLoader = useCallback(async (excludeIds: Set<string>): Promise<Track[]> => {
    const { data } = await supabase
      .from('posts')
      .select(`*, profiles!posts_user_id_fkey (username, display_name, avatar_url, badge_tier, badge_show, profile_theme)`)
      .eq('type', 'audio').eq('is_public', true).is('publish_at', null)
      .order('created_at', { ascending: false })
      .limit(120);
    const now = Date.now();
    return attachEngagementCountsAll(data)
      .filter((p: any) => p.media_url && !p.archived_at && !excludeIds.has(p.id))
      .map((p: any) => ({ p, s: scorePost(p, affinityProfile.current, followingRef.current, new Set(), now) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => toTrack(x.p));
  }, []);
  const playFeedSong = useCallback((item: Post, expand = false) => {
    if (isSwipeTap()) return; // never start audio from a swipe glide
    const songs = postsRef.current.filter((p: any) => p.type === 'audio' && p.media_url && !p.__ad);
    let queue = songs;
    let startIndex = songs.findIndex((p) => p.id === item.id);
    if (startIndex < 0) { queue = [item, ...songs]; startIndex = 0; }
    live.current.playQueue(queue.map(toTrack), startIndex, songLoader);
    if (expand) live.current.expand();
  }, [songLoader]);
  const onPlayTrack = useCallback((item: Post) => playFeedSong(item), [playFeedSong]);
  const onExpandTrack = useCallback((item: Post) => playFeedSong(item, true), [playFeedSong]);
  const onToggleMuted = useCallback(() => live.current.toggleVideoMuted(), []);
  const onToggleSongMute = useCallback(() => live.current.toggleSongMuted(), []);

  // Ad CTA — open through the link-safety guard (destination shown, risky links
  // flagged, dangerous ones blocked); the click is recorded only if the user
  // actually proceeds.
  const onAdCta = useCallback((item: any) => {
    if (isSwipeTap()) return;
    // Objective-aware: profile / shop / website, handled centrally.
    openAdCta(item, 'feed', live.current.currentUserId);
  }, []);
  // Ad 3-dot: opens the themed ad-options sheet (report / why this ad / settings).
  const onAdOptions = useCallback((item: any) => {
    const ad = item.__ad;
    if (!ad) return;
    openAdOptions({ campaignId: ad.campaignId, creativeId: ad.creativeId, advertiserName: ad.advertiserName });
  }, []);

  const onOptions = useCallback((item: Post) => {
    showOptions({
      postId: item.id,
      isOwn: item.user_id === live.current.currentUserId,
      authorId: item.user_id,
      authorName: item.profiles?.username,
      mediaType: item.type,
      // Seed Laybell TV eligibility + cast payload so the "Laybell TV" row shows
      // instantly on landscape videos (no lazy-fetch pop-in).
      aspect: item.aspect_ratio,
      caption: item.caption,
      thumbnail: item.thumbnail_url,
      onEdit: () => live.current.router.push(`/edit-post/${item.id}`),
      onDeleted: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
      onArchived: () => setPosts(prev => prev.filter(p => p.id !== item.id)),
      onBlocked: () => setPosts(prev => prev.filter(p => p.user_id !== item.user_id)),
    });
  }, []);

  // Load the bubbles the user has already swiped away (persisted across restarts).
  useEffect(() => { loadDismissed().then(setDismissedProof).catch(() => {}); }, []);

  // Fetch social proof for any real posts we haven't looked up yet, as the feed
  // fills. One batch per new set of ids; results merge into proofByPost, which —
  // being a new Map — changes renderPost's identity so the bubbles light up on
  // their cards (same mechanism the liked/saved sets use).
  useEffect(() => {
    const uid = currentUserId;
    if (!uid) return;
    const ids: string[] = [];
    for (const p of posts) {
      const ap = p as any;
      if (ap.__ad || ap.__promo || ap.__stories || ap.__pending || ap.__gate || ap.__people) continue;
      if (!p.id || p.id.startsWith('__')) continue;
      if (proofFetched.current.has(p.id)) continue;
      ids.push(p.id);
    }
    if (ids.length === 0) return;
    ids.forEach((id) => proofFetched.current.add(id));
    let alive = true;
    fetchSocialProof(uid, ids)
      .then((map) => {
        if (!alive || map.size === 0) return;
        setProofByPost((prev) => {
          const next = new Map(prev);
          for (const [k, v] of map) next.set(k, v);
          return next;
        });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [posts, currentUserId]);

  // Tap a bubble → open a DM to that person with the post staged as a reply.
  const onReplyProof = useCallback((actor: ProofActor, item: Post) => {
    // Open the inline reply sheet right here — do NOT navigate into the DM thread.
    selection();
    setReplyProofTarget({ actor, postId: item.id, liked: live.current.likedPosts.has(item.id) });
  }, []);

  // Swipe a bubble away → remember it so it stays gone on this and future loads.
  const onDismissProof = useCallback((item: Post) => {
    setDismissedProof((prev) => { const n = new Set(prev); n.add(item.id); return n; });
    addDismissed(item.id);
  }, []);

  const renderPost = useCallback(({ item }: { item: Post }) => (
    (item as any).__stories ? <StoriesTray /> :
    (item as any).__pending ? <PendingUploads /> :
    (item as any).__gate ? <FeedGateCard onArm={onGateArm} /> :
    (item as any).__people ? <PeopleRow currentUserId={currentUserId} /> :
    (item as any).__promo === 'shop' ? <ShopCard onPress={onShopPress} /> :
    (item as any).__promo === 'badges' ? <PromoCard {...PROMO_CARDS.badges} onPress={onBadgesPress} /> :
    (item as any).__promo === 'ads' ? <PromoCard {...PROMO_CARDS.ads} onPress={onAdsPress} /> :
    (item as any).__promo === 'spotlight' ? <PromoCard {...PROMO_CARDS.spotlight} onPress={onSpotlightPress} /> :
    (item as any).__promo === 'premium' ? <PromoCard {...PROMO_CARDS.premium} onPress={onPremiumPress} /> :
    <ElasticSwipeView resetKey={(item as any).__spotlight ? `spot:${(item as any).__spotlight.campaignId}` : item.id}>
      {(item as any).__ad ? (
        <SponsoredCard
          item={item}
          onCta={onAdCta}
          onOptions={onAdOptions}
          videoMuted={videoMuted}
          onToggleMuted={onToggleMuted}
        />
      ) : (
        <PostCard
          item={item}
          isOwn={item.user_id === currentUserId}
          isLiked={likedPosts.has(item.id)}
          isSaved={savedPosts.has(item.id)}
          audioActive={isPlaying && playingTrackId === item.id}
          songSquare={songSquareIds.has(item.id)}
          videoMuted={videoMuted}
          songMuted={songMuted}
          onProfile={onProfile}
          onProfileId={onProfileId}
          onOptions={onOptions}
          onOpenPost={onOpenPost}
          onOpenReel={onOpenReel}
          onComments={onComments}
          onLikesPress={onLikesPress}
          onPlayTrack={onPlayTrack}
          onExpandTrack={onExpandTrack}
          onToggleMuted={onToggleMuted}
          onToggleSongMute={onToggleSongMute}
          onLike={onLike}
          onSave={onSave}
          onShare={onShare}
          onSlideAudioActive={onSlideAudioActive}
          onMediaZoom={onMediaZoom}
          // The just-posted post (pinned at the top) wears the celebration overlay on its
          // real card, so the video autoplays and its song plays like any other post.
          proofData={dismissedProof.has(item.id) ? undefined : proofByPost.get(item.id)}
          onReplyProof={onReplyProof}
          onDismissProof={onDismissProof}
          celebration={celebrateId && item.id === celebrateId
            ? <PostCelebration onView={() => onOpenPost(item)} onShare={() => onShare(item)} />
            : undefined}
        />
      )}
    </ElasticSwipeView>
  // Scroll-varying playback state deliberately ABSENT from these deps (it lives
  // in lib/feedVideo — cards subscribe directly): renderPost identity now only
  // changes on user-initiated events (like/save, track change, mute), never
  // during a plain scroll — so FlatList's mounted cells bail via PureComponent.
  // songSquareIds is a NEW Set whenever the list changes, which is exactly when
  // the square positions can move — so it belongs here. Leaving it out would
  // freeze the pattern at whatever the first load happened to be.
  ), [currentUserId, likedPosts, savedPosts, isPlaying, playingTrackId, videoMuted, songMuted, songSquareIds, celebrateId, proofByPost, dismissedProof, onReplyProof, onDismissProof,
      onProfile, onProfileId, onOptions, onOpenPost, onOpenReel, onComments, onLikesPress, onPlayTrack, onExpandTrack, onToggleMuted, onToggleSongMute, onLike, onSave, onShare, onSlideAudioActive, onAdCta, onAdOptions, onGateArm, onShopPress, onBadgesPress, onAdsPress, onSpotlightPress, onPremiumPress]);

  if (loading) {
    return (
      <View style={styles.container}>
        <FeedSkeleton posts={2} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Header — floats over the feed and tucks away as you scroll down,
          returning the moment you scroll up (Instagram-style reactive chrome).
          The feed pads itself by the measured header height below. */}
      <Animated.View
        style={[
          styles.headerFloat,
          // The block carries NO fill of its own on either platform now — the
          // surface is drawn by the two children below so its bottom edge can
          // dissolve. See headerSurface.
          styles.headerGlass,
          headerSlideStyle,
        ]}
        // Measured plainly now. The block has ONE height — the tray no longer
        // collapses — so there is no longer a wrong moment to measure it at.
        onLayout={(e) => setHeaderH(e.nativeEvent.layout.height)}
      >
        {/* iOS: real frosted material behind the floating header (matches the tab
            bar), so the feed blurs through it instead of hiding under a flat slab.
            It backs the WHOLE block — header row + tray — because `headerGlass`
            makes the block itself transparent, and the tray moving in here would
            otherwise sit on nothing with the feed scrolling behind it. */}
        {/* ── The header's surface ─────────────────────────────────────────────
            The sliver was a 0.5pt rule across the bottom of this block — the
            hardest edge on the screen, drawn exactly where the chrome should be
            letting go of the feed. It is gone, and that alone removes most of
            it: the header's fill and the cards below it are both
            colors.background, so with no rule between them there is barely a
            boundary left to see.

            The gradient below is a shadow that grounds the bar. It hangs BELOW
            the block rather than eating into it, so the fill stays at full
            strength behind the header row and the stories tray — the tray only
            has 8pt of bottom padding, and shading inside the block would darken
            the story labels instead of the edge. */}
        {Platform.OS === 'ios' ? (
          <BlurView
            tint={mode === 'light' ? 'systemChromeMaterialLight' : 'systemChromeMaterialDark'}
            intensity={40}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
        ) : (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]} pointerEvents="none" />
        )}
        <LinearGradient
          // A SHADOW, not a continuation of the fill — and on the light theme
          // that distinction is the whole thing. Fading colors.background there
          // meant fading #F2F1ED, a near-white haze spilling onto the feed:
          // it read as fog or a smeared lens rather than an edge, because a pale
          // wash over pale content carries no depth information at all.
          //
          // Black at low alpha does the job a header edge actually wants doing.
          // It also turns out nothing was lost by dropping the fill-matching:
          // the header and the post cards are BOTH colors.background, so there
          // was never a colour step at that seam for the gradient to hide. The
          // hairline was the entire visible artefact, and that is already gone.
          //
          // Dark carries more of it than light. Over a near-black feed a black
          // shadow barely registers, so it needs the extra alpha to do anything
          // at all — and where it does register is over a bright photo at the
          // top of the feed, which is exactly where the bar wants grounding.
          colors={
            mode === 'light'
              ? ['rgba(0,0,0,0.15)', 'rgba(0,0,0,0.05)', 'rgba(0,0,0,0)']
              : ['rgba(0,0,0,0.30)', 'rgba(0,0,0,0.10)', 'rgba(0,0,0,0)']
          }
          // Front-loaded: nearly all the density sits at the seam, then it trails
          // off. A linear ramp is visibly dark along its whole run, which is what
          // reads as a band laid over the feed instead of a shadow cast by the bar.
          locations={[0, 0.4, 1]}
          style={styles.headerFade}
          pointerEvents="none"
        />
      <View style={[styles.header, styles.headerGlass]}>
        <View style={styles.headerLeft}>
          <TouchableOpacity
            style={styles.logoBtn}
            onPress={() => { revealChevron(); setMenuOpen(true); }}
            activeOpacity={0.7}
          >
            {/* No shine here. Clipping a highlight to the LETTERFORMS needs a
                text mask (masked-view / svg / skia) — all native deps, so a
                rebuild — and an unmasked sweep is a rectangle crossing a
                rectangle, which read as a glitch rather than a finish. */}
            {/* Two stacked copies — see the logoFade note above. The yellow pair
                stays opaque underneath and sizes the box; the neutral pair rides
                on top and only its opacity moves. */}
            <View style={styles.logoWrap}>
              <Text style={styles.headerLogo}>Laybell</Text>
              <Text style={styles.tm}>™</Text>
              <Animated.View style={[styles.logoOverlay, { opacity: logoFade }]} pointerEvents="none">
                <Text style={[styles.headerLogo, styles.logoNeutral]}>Laybell</Text>
                <Text style={[styles.tm, styles.logoNeutral]}>™</Text>
              </Animated.View>
            </View>
            <Animated.View style={[styles.logoChevron, { opacity: chevronOpacity }]} pointerEvents="none">
              <Ionicons name="chevron-down" size={20} color={colors.primaryLight} />
            </Animated.View>
          </TouchableOpacity>
          {/* Live: a tv with a red LIVE disc on its screen — opens the live feed. */}
          <TouchableOpacity style={styles.liveBtn} onPress={() => confirmLeaveListen(() => router.push('/live'))} activeOpacity={0.7}>
            <Ionicons name="tv-outline" size={30} color={colors.text} />
            <View style={styles.liveDisc}>
              <Text style={styles.liveDiscText}>LIVE</Text>
            </View>
          </TouchableOpacity>
        </View>
        <View style={styles.headerRight}>
          <TouchableOpacity
            style={styles.headerIconBtn}
            hitSlop={HEADER_HIT_SLOP}
            onPress={() => { setUnreadCount(0); router.push('/notifications'); }}
          >
            {/* The bell rings itself while something is waiting and turns red;
                the unread count DROPS OUT of its base for ~3s on a fresh
                notification and every few rings (LaybellBell handles both).
                onPress zeroes unreadCount, so opening notifications clears it.
                Gated on isFocused so the ring/badge timers exist only while this
                tab is on screen. The messages button keeps its own corner
                badge. */}
            <LaybellBell
              matchIconSize={28}
              color={colors.text}
              unreadColor={colors.error}
              unread={unreadCount > 0}
              count={unreadCount}
              focused={isFocused}
            />
          </TouchableOpacity>

          <TouchableOpacity style={styles.headerIconBtn} hitSlop={HEADER_HIT_SLOP} onPress={() => router.push('/messages')}>
            {/* 31, deliberately larger than the bell's matchIconSize of 28 —
                the two are NOT height-matched any more, by choice. Raising this
                without raising matchIconSize is what creates that difference,
                so don't "fix" one to the other without asking. */}
            <Ionicons name="chatbubbles-outline" size={31} color={colors.text} />
            {unreadMessages > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{unreadMessages > 9 ? '9+' : unreadMessages}</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
      </View>
      </Animated.View>

      {/* Feed-mode dropdown */}
      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <TouchableOpacity
          style={styles.menuOverlay}
          activeOpacity={1}
          onPress={() => setMenuOpen(false)}
        >
          <View style={styles.menuCard}>
            {([
              { key: 'all', label: 'All', icon: 'globe-outline' },
              { key: 'following', label: 'Following', icon: 'person-add-outline' },
              { key: 'friends', label: 'Friends', icon: 'people-outline' },
            ] as const).map((opt) => {
              const active = feedMode === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[styles.menuItem, active && styles.menuItemActive]}
                  onPress={() => { setFeedMode(opt.key); setMenuOpen(false); }}
                >
                  <Ionicons
                    name={opt.icon}
                    size={20}
                    color={active ? colors.primaryLight : colors.textSecondary}
                  />
                  <Text style={[styles.menuItemText, active && styles.menuItemTextActive]}>{t(`feed.filter.${opt.key}`)}</Text>
                  {active && (
                    <Ionicons name="checkmark" size={18} color={colors.primaryLight} style={styles.menuCheck} />
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </Modal>

      <FlashList
        ref={feedListRef}
        scrollEnabled={!zoomLock}
        data={promoFeedData}
        // Spotlight instances key off their campaign so a promoted post can
        // never key-collide with itself (organic copies are filtered at merge).
        // In v2 this is also the recycler's stable id — load-bearing.
        keyExtractor={(item) => ((item as any).__stories ? 'stories' : (item as any).__pending ? 'pending' : (item as any).__people ? 'people' : (item as any).__promo ? `promo:${(item as any).__promo}` : item.__spotlight ? `spot:${item.__spotlight.campaignId}` : item.id)}
        // Recycle pools are per-type: an ad cell must never be recycled into a
        // post cell (renderPost's root ternary would swap component trees —
        // a full remount AND a polluted pool).
        getItemType={(item) => ((item as any).__stories ? 'stories' : (item as any).__pending ? 'pending' : (item as any).__people ? 'people' : (item as any).__promo ? `promo:${(item as any).__promo}` : (item as any).__gate ? 'gate' : (item as any).__ad ? 'ad' : 'post')}
        renderItem={renderPost}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={feedContentStyle}
        // Drives the reactive chrome (discrete state picks + native glides) and
        // the velocity gate. The gate deliberately does NOT engage at drag
        // start anymore: that was a 2026-06 patch that paused the playing
        // video's native player at EVERY touch-down to mask a re-render burst
        // whose root cause (renderPost identity churn) has since been fixed —
        // Instagram-style, videos now keep playing through slow/medium scrolls
        // and the gate engages only on real velocity (≥GATE_IN).
        onScroll={(e) => {
          const y = e.nativeEvent.contentOffset.y;
          // Stories show only at the top. Small threshold so a rubber-band
          // overscroll or a stray pixel doesn't flap the collapse.
          if (Math.abs(y - lastTapGuardY.current) > 2) { lastTapGuardY.current = y; lastScrollMoveAt.current = Date.now(); }
          trackFeedScroll(y, e.nativeEvent.contentSize.height - e.nativeEvent.layoutMeasurement.height);
          trackScrollVelocity(y);
        }}
        onScrollBeginDrag={() => { scrollingRef.current = true; draggingRef.current = true; feedTouchedRef.current = true; cancelMusicFlush(); feedDragStart(); }}
        // The lift, not the stop. Momentum may still be running (scrollingRef
        // stays set through it); this only re-opens checkScrollStop's ability
        // to call rest, which it then does on the usual 100ms-idle rule — so a
        // finger lifted with no fling still settles ~100ms later, as before.
        onScrollEndDrag={() => { draggingRef.current = false; feedDragEnd(); }}
        // draggingRef is cleared here too, not just on the lift: momentum can
        // only run once the finger is up, so this is the second terminal event
        // for a drag. Belt and braces — if onScrollEndDrag were ever missed, a
        // stuck draggingRef would leave checkScrollStop re-arming forever and
        // rest would never be declared at all, which is worse than the hitch.
        onMomentumScrollEnd={() => { draggingRef.current = false; flushVideoAtRest(); setFastScroll(false); settleFeedChrome(); scrollingRef.current = false; armMusicFlush(); }}
        // 16 is deliberate: the chrome is discrete now (no per-frame JS follow),
        // so 60Hz sampling halves per-frame JS scroll work vs throttle 1 —
        // headroom for cell mounts. Don't "fix" this back to 1.
        scrollEventThrottle={16}
        // (FlatList-era knobs — windowSize/maxToRenderPerBatch/
        // initialNumToRender/removeClippedSubviews — don't exist in v2:
        // recycling replaces batched mounting; drawDistance stays at its 250dp
        // default, raise only if posters visibly pop in late.)
        viewabilityConfigCallbackPairs={viewabilityConfigCallbackPairs}
        refreshControl={
          <RefreshControl
            progressViewOffset={headerH}
            refreshing={refreshing}
            // Reload the seen-set from storage first so posts shown in prior
            // loads get the seen-penalty and genuinely new/unseen recent posts
            // rise to the top on every pull-to-refresh.
            onRefresh={async () => {
              impactLight(); // tactile confirm the pull-to-refresh caught
              setRefreshing(true);
              setPromoSeed((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0); // rotate the feature cards

              // RE-GATE (owner design): a refresh brings fresh content, so the
              // optimization pass must repeat — the gate returns at the bottom
              // of the new post 3 and re-arms/prefetches for the new list.
              if (gateUnlockTimer.current) { clearTimeout(gateUnlockTimer.current); gateUnlockTimer.current = null; }
              gateArmedRef.current = false;
              setFeedGateUnlocked(false);
              refreshStories();
              // Release any pinned just-posted posts so they fall into natural rank, and
              // clear the celebration overlay so the real post reads as a plain card.
              clearPinned();
              clearDone();
              clearCelebrate();
              const seen = await loadSeenPostIds();
              setSeenPostIds(seen);
              await fetchPosts(currentUserId || undefined, seen);
            }}
            tintColor={colors.primary}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Ionicons name="musical-notes" size={48} color={colors.textTertiary} />
            <Text style={styles.emptyTitle}>
              {feedMode === 'following'
                ? t('feed.emptyFollowingTitle')
                : feedMode === 'friends'
                ? t('feed.emptyFriendsTitle')
                : t('feed.emptyTitle')}
            </Text>
            <Text style={styles.emptySubtitle}>
              {feedMode === 'following'
                ? t('feed.emptyFollowingSub')
                : feedMode === 'friends'
                ? t('feed.emptyFriendsSub')
                : t('feed.emptySub')}
            </Text>
            {feedMode !== 'all' && (
              <TouchableOpacity style={styles.exploreBtn} onPress={() => router.push('/(tabs)/explore')}>
                <Text style={styles.exploreBtnText}>{t('feed.discoverArtists')}</Text>
                <Ionicons name="arrow-forward" size={16} color={colors.text} />
              </TouchableOpacity>
            )}
          </View>
        }
      />

      <AddToPlaylistModal
        visible={!!playlistModalPostId}
        postId={playlistModalPostId ?? ''}
        onClose={() => setPlaylistModalPostId(null)}
      />

      {/* Inline reply sheet for the social-proof bubble (stays on the feed). */}
      <SocialReplySheet
        target={replyProofTarget}
        currentUserId={currentUserId}
        onClose={() => setReplyProofTarget(null)}
        context="post"
        onToggleLike={(postId) => { const it = posts.find((p) => p.id === postId); if (it) onLike(it); }}
      />

      <CommentsSheet
        visible={!!commentsFor}
        postId={commentsFor?.id ?? ''}
        ownerId={commentsFor?.ownerId}
        onClose={() => setCommentsFor(null)}
        onPosted={() => {
          const it = commentsFor?.item;
          if (it?.__spotlight) recordSpotlightTap(it, 'comment', currentUserId);
        }}
      />
    </View>
  );
}

const makeStyles = (colors: ThemePalette) => StyleSheet.create({
  // Centered pill over a video card whose Cloudflare encode hasn't finished
  // (video_status='processing') — the honest alternative to a black player.
  encodingPill: {
    position: 'absolute', alignSelf: 'center', top: '46%',
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 18,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  encodingPillText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  compositionBadge: { position: 'absolute', top: 10, left: 10 },
  // Absolute-fill (same trick as the story camera): escapes the pager's
  // bar-height scene padding so the feed truly extends under the tab bar —
  // when the reactive chrome hides the bar, CONTENT shows there, not a
  // background strip. The list pads its own bottom to clear the bar instead.
  container: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.background },
  loadingContainer: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },

  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.xxl + SPACING.sm,
    paddingBottom: SPACING.sm,
    // No rule here either. It was already being cancelled inline at the call
    // site, so it only survived as a trap for the next person to reintroduce.
  },
  // Reactive chrome: the header floats over the feed (which pads itself by the
  // measured height) so it can slide away without reflowing the list.
  headerFloat: {
    position: 'absolute',
    top: 0, left: 0, right: 0,
    zIndex: 20,
  },
  // The block itself never paints: its children do, so the bottom can dissolve.
  headerGlass: { backgroundColor: 'transparent' },
  // The shadow, hanging just BELOW the block so it falls over the feed rather
  // than over the tray. Android can clip a child drawn outside its parent; if it
  // does, the fallback is simply the hairline-free edge, which is already the
  // larger half of the fix.
  headerFade: { position: 'absolute', left: 0, right: 0, bottom: -HEADER_FADE, height: HEADER_FADE },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  logoBtn: { flexDirection: 'row', alignItems: 'center' },
  liveBtn: { position: 'relative', padding: 2, marginTop: 2 },
  // Red disc centered on the tv's screen area (the glyph's top ~2/3).
  liveDisc: {
    position: 'absolute',
    top: 7,
    left: 8.5,
    width: 17,
    height: 17,
    borderRadius: 8.5,
    backgroundColor: '#F43F5E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveDiscText: { color: '#fff', fontSize: 5.5, fontWeight: '800', letterSpacing: 0.2 },
  headerLogo: {
    color: colors.primaryLight,
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  logoChevron: { marginLeft: 2, marginTop: 4 },
  // Wordmark + ™ tucked into the bottom-right corner of "Laybell".
  logoWrap: { flexDirection: 'row', alignItems: 'flex-end' },
  // The neutral copy, pinned over the yellow one. Same flex rules as logoWrap so
  // the two lay out identically and the letters land on each other exactly.
  logoOverlay: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row', alignItems: 'flex-end',
  },
  logoNeutral: { color: colors.text },
  tm: { fontSize: 11, fontWeight: '700', color: colors.primaryLight, marginLeft: 1, marginBottom: 3 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  headerIconBtn: { position: 'relative', padding: 2 },

  menuOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  menuCard: {
    position: 'absolute',
    top: SPACING.xxl + SPACING.sm + 44,
    left: SPACING.md,
    minWidth: 200,
    backgroundColor: colors.surfaceElevated,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: SPACING.xs,
    ...SHADOWS.md,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: SPACING.sm + 2,
    paddingHorizontal: SPACING.md,
  },
  menuItemActive: { backgroundColor: colors.primary + '14' },
  menuItemText: { color: colors.textSecondary, fontSize: 16, fontWeight: '600' },
  menuItemTextActive: { color: colors.text, fontWeight: '700' },
  menuCheck: { marginLeft: 'auto' },

  badge: {
    position: 'absolute', top: -4, right: -5,
    minWidth: 19, height: 19, borderRadius: 9.5,
    // Always the brand red with a WHITE number — a notification badge reads the
    // same on every platform and must not follow the theme's text colour into
    // black on the light theme. No outline — a solid red circle.
    backgroundColor: colors.error,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
  },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },

  feedContent: { paddingBottom: SPACING.xxl + 60 },

  postCard: {
    backgroundColor: colors.background,
    borderBottomWidth: 0.5,
    borderBottomColor: colors.borderSubtle,
    paddingBottom: SPACING.xs,
  },

  postHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    gap: SPACING.sm,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: RADIUS.full,
    backgroundColor: colors.avatarBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.text, fontSize: 15, fontWeight: '700' },
  // minWidth:0 lets this flex child shrink below its content width, so a long
  // name truncates instead of shoving the spotlight pill onto the Follow button.
  postHeaderInfo: { flex: 1, minWidth: 0 },
  postNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // Spotlight indicator: plain yellow sparkle + text, no orange pill/circle.
  // flexShrink:0 keeps it intact; the name (flexShrink:1) yields space instead.
  spotPill: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    marginLeft: 4, flexShrink: 0,
  },
  spotPillText: { color: colors.primaryLight, fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },
  // flexShrink:1 so a long name ellipsizes rather than pushing siblings out.
  postDisplayName: { color: colors.text, fontSize: 14, fontWeight: '700', letterSpacing: 0.1, flexShrink: 1 },
  postUsername: { color: colors.textMeta, fontSize: 12, marginTop: 1 },
  typeIconWrap: {
    width: 28, height: 28, borderRadius: RADIUS.full,
    backgroundColor: colors.primary + '18',
    alignItems: 'center', justifyContent: 'center',
  },

  postMedia: {
    width: '100%',
    backgroundColor: colors.surfaceLight,
  },
  // Carries no background: it sits between the card and the photo, and a fill
  // here would show through wherever the pinch lifts the image off its bed.
  zoomWrap: { width: '100%' },
  postVideo: {
    width: '100%',
    backgroundColor: '#000',
  },
  videoAudioBtn: {
    position: 'absolute', top: SPACING.sm, right: SPACING.sm,
    width: 34, height: 34, borderRadius: RADIUS.full,
    backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center',
  },
  tagBtnOverlay: { position: 'absolute', left: SPACING.sm, bottom: SPACING.sm },
  // When a social-proof bubble is present it takes the bottom-left corner, so the
  // tagged-people chip floats just above it instead of colliding.
  tagBtnOverlayRaised: { position: 'absolute', left: SPACING.sm, bottom: SPACING.sm + 54 },
  // The social-proof bubble's anchor: bottom-left of the media (the IG spot). The
  // wrapper is box-none so only the bubble itself catches touches — the media tap
  // still works everywhere around it.
  proofWrap: { position: 'absolute', left: SPACING.sm, bottom: SPACING.sm, zIndex: 7 },
  postImage: {
    width: '100%',
    height: 320,
    backgroundColor: colors.surfaceLight,
  },

  audioCardWrap: { marginHorizontal: SPACING.md, marginVertical: SPACING.sm, borderRadius: RADIUS.md, overflow: 'hidden' },
  audioCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: SPACING.md,
    borderRadius: RADIUS.md,
  },
  audioLeft: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, flex: 1 },
  audioIconRing: {
    width: 44, height: 44, borderRadius: RADIUS.full,
    backgroundColor: colors.primary + '44',
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: colors.primary + '88',
  },
  audioCover: { width: 48, height: 48, borderRadius: RADIUS.sm, overflow: 'hidden' },
  audioCoverImg: { width: 48, height: 48 },
  audioCoverOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)',
  },
  audioIconRingActive: {
    backgroundColor: colors.primaryDark,
    borderColor: colors.primaryLight,
    ...SHADOWS.glow,
  },
  audioTitle: { color: colors.text, fontSize: 14, fontWeight: '600', maxWidth: 180 },
  audioMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  audioArtist: { color: colors.textSecondary, fontSize: 12 },
  audioStreams: { color: colors.textTertiary, fontSize: 12 },

  captionRow: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    paddingHorizontal: SPACING.md, paddingTop: SPACING.sm,
  },
  caption: {
    color: colors.text,
    fontSize: 14,
    lineHeight: 21,
    flexShrink: 1,
  },

  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.xs,
  },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  actionBtnRight: { marginLeft: 'auto' },
  // tabular-nums keeps every digit the same width, so a count ticking up (999→1000)
  // or differing between posts never nudges the icons beside it.
  actionCount: { color: colors.textSecondary, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },

  emptyContainer: { alignItems: 'center', paddingTop: 100, gap: SPACING.md },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: '700' },
  emptySubtitle: { color: colors.textSecondary, fontSize: 14, textAlign: 'center', paddingHorizontal: SPACING.lg },
  exploreBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: colors.primary, borderRadius: RADIUS.full,
    paddingVertical: SPACING.sm + 2, paddingHorizontal: SPACING.lg,
    marginTop: SPACING.sm,
  },
  exploreBtnText: { color: colors.text, fontSize: 14, fontWeight: '700' },
});
