import { describe, expect, test } from "vitest";
import {
  LINK_FEATURE_REQUIREMENTS,
  REQUIRED_LINK_FEATURES,
  noLinkFeatures,
  withRequiredLinkFeatures,
  type NativeLinkFeatures,
} from "./native-link-info-core.js";

describe("the required link feature keys", () => {
  test("a program with no feature spells every required key off and nothing else", () => {
    const features = noLinkFeatures();
    // The same keys in the same order: the list is read off this value.
    expect(Object.keys(features)).toEqual([...REQUIRED_LINK_FEATURES]);
    expect(Object.values(features).every((value) => value === false)).toBe(true);
    expect(new Set(REQUIRED_LINK_FEATURES).size).toBe(REQUIRED_LINK_FEATURES.length);
    expect(REQUIRED_LINK_FEATURES).toContain("fetch");
    // An optional key is absent when off, never false.
    expect("workers" in features).toBe(false);
  });

  test("each call builds its own value, and turning a key on keeps its place", () => {
    const first = noLinkFeatures();
    first.fetch = true;
    expect(noLinkFeatures().fetch).toBe(false);
    // The warm-cache profiles turn on one feature this way.
    const warmed: NativeLinkFeatures = { ...noLinkFeatures(), fetch: true };
    expect(Object.keys(warmed)).toEqual([...REQUIRED_LINK_FEATURES]);
    expect(Object.entries(warmed).filter(([, on]) => on)).toEqual([["fetch", true]]);
  });
});

describe("the features a link feature requires", () => {
  test("http2 links the http and net units it calls into", () => {
    const features = withRequiredLinkFeatures({ ...noLinkFeatures(), http2: true });
    expect(Object.entries(features).filter(([, on]) => on)).toEqual([
      // The dyn-async unit judges assert.rejects through scr_assert.c's
      // helpers, so a program that links it links the assert unit too.
      ["assert", true],
      // http2 reports DEP0194 through the dyn-async unit, which rides the
      // performance-loop unit (#4261).
      ["dynAsync", true],
      ["net", true],
      ["http", true],
      ["http2", true],
      ["perfLoop", true],
    ]);
    // The keys and their order are the ones cache keys carry.
    expect(Object.keys(features)).toEqual([...REQUIRED_LINK_FEATURES]);
  });

  test("only a program that iterates a message links the stream unit with http", () => {
    // An http program that never reaches an IncomingMessage's
    // Symbol.asyncIterator keeps the stream unit off its link line; the body
    // bridge is what needs it, and only the httpBodyIter build has one.
    const plain = withRequiredLinkFeatures({ ...noLinkFeatures(), http: true });
    expect(plain.stream).toBe(false);
    expect(plain.emitter).toBe(false);
    const iterating = withRequiredLinkFeatures({ ...noLinkFeatures(), httpBodyIter: true });
    expect(iterating.stream).toBe(true);
    expect(iterating.emitter).toBe(true);
  });

  test("a program without a requiring feature keeps its value", () => {
    for (const name of REQUIRED_LINK_FEATURES) {
      if (LINK_FEATURE_REQUIREMENTS.some(({ feature }) => feature === name)) continue;
      const alone: NativeLinkFeatures = { ...noLinkFeatures(), [name]: true };
      const before = JSON.stringify(alone);
      expect(withRequiredLinkFeatures(alone)).toBe(alone);
      expect(JSON.stringify(alone), name).toBe(before);
    }
    // An island links the checked-dynamic promise unit for its own calls, and
    // that unit brings the assert unit with it.
    const optional: NativeLinkFeatures = { ...noLinkFeatures(), workers: true, nodeIsland: true };
    expect(JSON.stringify(withRequiredLinkFeatures(optional))).toBe(
      JSON.stringify({ ...noLinkFeatures(), workers: true, nodeIsland: true, assert: true }),
    );
  });

  test("the inspect unit links the invoke unit it calls", () => {
    // scr_inspect.c calls scr_dyn_call for a [nodejs.util.inspect.custom] hook
    // in every build it compiles, and for a stylize or sorted callback in its
    // SCR_INSPECT_CALLBACKS build; the util runtime linked alone for styleText
    // selects no other invoke feature, so inspect has to bring the unit.
    const features = withRequiredLinkFeatures({ ...noLinkFeatures(), inspect: true });
    expect(features.dynInvoke).toBe(true);
  });

  test("the event-target unit links the invoke unit it calls", () => {
    // scr_event_target.c calls scr_dyn_call for then, handleEvent and listener
    // callbacks, and the pack carries it for eventTarget, abortSignal,
    // nativeFetch and webSocket; a program that selects it without dynInvoke
    // fails to link (lld-link: undefined symbol scr_dyn_invoke referenced by
    // scr_event_target.o, seen on Windows for the fs-links fixture).
    for (const feature of ["eventTarget", "abortSignal", "webSocket"] as const) {
      const features = withRequiredLinkFeatures({ ...noLinkFeatures(), [feature]: true });
      expect(features.dynInvoke, feature).toBe(true);
    }
  });

  test("each requirement names other features, once", () => {
    const features = LINK_FEATURE_REQUIREMENTS.map(({ feature }) => feature);
    expect(new Set(features).size).toBe(features.length);
    for (const { feature, requires } of LINK_FEATURE_REQUIREMENTS) {
      expect(requires.length, feature).toBeGreaterThan(0);
      expect(requires, feature).not.toContain(feature);
      expect(new Set(requires).size, feature).toBe(requires.length);
    }
  });
});
