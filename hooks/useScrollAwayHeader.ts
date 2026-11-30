import { useCallback, useEffect, useRef, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useSharedValue, useAnimatedScrollHandler, useAnimatedStyle } from 'react-native-reanimated';

/**
 * A single profile header that scrolls away as the active tab's feed scrolls —
 * the Instagram / Home-story-rail feel. It is rendered ONCE (it carries
 * StorybookShelf, which runs a per-instance focus effect + ensureAutoRecaps, so
 * it must never be duplicated across the tab bodies) as an absolute layer that
 * translates up in lockstep with scroll.
 *
 * The scroll is read with Reanimated's useAnimatedScrollHandler and the transform
 * with useAnimatedStyle, so BOTH run on the UI thread: the header tracks the
 * finger with zero lag, on 60Hz and 120Hz alike. (The earlier core-Animated
 * version drove the value over the JS bridge, which trailed a frame; and a
 * native-driver Animated.event on a plain list throws "_c.call is not a
 * function" — Reanimated avoids both.) The bodies must therefore be Reanimated
 * animated components: Reanimated.ScrollView, and Reanimated.createAnimatedComponent(FlashList).
 *
 * Per-tab scroll: every tab body keeps its own independent scroll offset, so each
 * gets its own shared value + handler. The header binds to whichever tab is
 * active, so switching tabs shows it at that body's remembered position with no
 * cross-tab bleed. The feed reserves the header's height via contentContainer
 * paddingTop, and an overflow:hidden wrapper around [header + pager] clips the
 * header at the nav bar.
 *
 * Usage (both profile screens):
 *   const AnimatedFlashList = Reanimated.createAnimatedComponent(FlashList);
 *   const h = useScrollAwayHeader(TAB_KEYS, activeTab);
 *   <View style={{ flex: 1, overflow: 'hidden' }}>
 *     <Reanimated.View onLayout={h.onOverlayLayout} style={[styles.headerOverlay, h.headerStyle]}>
 *       {card}{tabStrip}
 *     </Reanimated.View>
 *     <Pager>{ each body: <AnimatedFlashList | Reanimated.ScrollView>
 *              onScroll={h.onScrollForTab(key)} scrollEventThrottle={16}
 *              contentContainerStyle={[styles.pageContent, { paddingTop: h.overlayH }]} }</Pager>
 *   </View>
 */
export function useScrollAwayHeader(tabKeys: readonly string[], activeTab: string) {
  // One UI-thread scroll value + one scroll handler per tab body. TAB_KEYS is a
  // fixed-length module constant on both profile screens, so these .map()s call
  // the exact same hooks in the same order on every render — the rules-of-hooks
  // lint just can't prove the length is constant, hence the disable.
  /* eslint-disable react-hooks/rules-of-hooks */
  const scrollYs = tabKeys.map(() => useSharedValue(0));
  const handlers = scrollYs.map((sv) =>
    useAnimatedScrollHandler((e) => { sv.value = e.contentOffset.y; }));
  /* eslint-enable react-hooks/rules-of-hooks */

  const [overlayH, setOverlayH] = useState(0);
  const onOverlayLayout = useCallback((e: LayoutChangeEvent) => {
    // Transforms don't affect layout, so this is the header's natural height even
    // while it's translated off-screen.
    const h = e.nativeEvent.layout.height;
    if (h > 0) setOverlayH((prev) => (Math.abs(h - prev) > 0.5 ? h : prev));
  }, []);

  const idx = Math.max(0, tabKeys.indexOf(activeTab));
  const activeSV = scrollYs[idx];
  const headerStyle = useAnimatedStyle(() => {
    const max = overlayH;
    // Clamp to [0, overlayH]: never past the header's own height (the wrapper
    // clips the rest), and never positive (so an overscroll bounce at the top
    // doesn't push the header down).
    const y = activeSV.value < 0 ? 0 : (activeSV.value > max ? max : activeSV.value);
    return { transform: [{ translateY: -y }] };
  }, [activeSV, overlayH]);

  const onScrollForTab = useCallback(
    (key: string) => handlers[Math.max(0, tabKeys.indexOf(key))],
    [handlers, tabKeys],
  );

  // ── Pin the header across tab switches (the Instagram feel) ──────────────────
  // Each tab keeps its own scroll offset, so switching between a scrolled tab and
  // a fresh one would POP the header to a new spot. On every switch we carry the
  // outgoing tab's header offset onto the incoming body: scroll it to the same
  // position (clamped to the header's height) so the header holds still and only
  // the grid underneath changes.
  //
  // Done imperatively through a plain ref + scrollToOffset (FlashList) / scrollTo
  // (ScrollView), NOT a Reanimated worklet — so it works whether a tab body is an
  // animated FlashList or a plain one, and it is purely ADDITIVE: if a ref is
  // missing it simply no-ops and the header falls back to today's behaviour.
  // Register each body with `ref={setTabRef(key)}`.
  const tabRefs = useRef<Record<string, any>>({});
  const setTabRef = useCallback(
    (key: string) => (r: any) => { if (r) tabRefs.current[key] = r; },
    [],
  );
  const prevActiveRef = useRef(activeTab);
  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = activeTab;
    // This handles a TAP switch: it aligns the incoming body before the animated
    // page change reveals it, so the header holds. A finger SWIPE instead aligns
    // on drag-start (pinOthersTo), before the finger reveals the neighbour; by the
    // time this runs on settle the tab is already aligned and the guard below
    // no-ops. Both clamp identically, so whichever runs second never re-hops.
    if (prev === activeTab || overlayH <= 0) return;
    const prevIdx = Math.max(0, tabKeys.indexOf(prev));
    const newIdx = Math.max(0, tabKeys.indexOf(activeTab));
    const clamp = (v: number) => (v < 0 ? 0 : v > overlayH ? overlayH : v);
    const target = clamp(scrollYs[prevIdx].value);
    // Already aligned (both fully collapsed, or both at the top) → nothing to do.
    if (Math.abs(clamp(scrollYs[newIdx].value) - target) < 0.5) return;
    scrollYs[newIdx].value = target; // header reads the carried offset at once
    const ref = tabRefs.current[activeTab];
    if (ref) {
      if (typeof ref.scrollToOffset === 'function') ref.scrollToOffset({ offset: target, animated: false });
      else if (typeof ref.scrollTo === 'function') ref.scrollTo({ y: target, animated: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, overlayH]);

  // Align every OTHER tab's body to the active tab's current header offset, NOW —
  // called by a pager at drag-start, so the neighbour it is about to reveal
  // already sits where the pinned header expects it and nothing hops into place.
  // Clamped to the header's height: tabs share the header COLLAPSE, never a full
  // deep-scroll offset, so a shorter tab is never yanked past its own content.
  const pinOthersTo = (activeKey: string) => {
    if (overlayH <= 0) return;
    const clamp = (v: number) => (v < 0 ? 0 : v > overlayH ? overlayH : v);
    const aIdx = Math.max(0, tabKeys.indexOf(activeKey));
    const target = clamp(scrollYs[aIdx].value);
    tabKeys.forEach((k, i) => {
      if (k === activeKey) return;
      if (Math.abs(clamp(scrollYs[i].value) - target) < 0.5) return;
      scrollYs[i].value = target;
      const ref = tabRefs.current[k];
      if (ref) {
        if (typeof ref.scrollToOffset === 'function') ref.scrollToOffset({ offset: target, animated: false });
        else if (typeof ref.scrollTo === 'function') ref.scrollTo({ y: target, animated: false });
      }
    });
  };

  return { onScrollForTab, onOverlayLayout, overlayH, headerStyle, setTabRef, pinOthersTo };
}
